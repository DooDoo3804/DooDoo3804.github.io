---
layout: post
title: "Spring 트랜잭션 동기화와 이벤트: 커밋 후 훅부터 트랜잭셔널 아웃박스까지"
subtitle: "TransactionSynchronizationManager, @TransactionalEventListener의 phase, 그리고 커밋과 메시지 발행을 함께 보장하는 방법"
date: "2026-12-07"
author: "DoYoon Kim"
header-style: text
catalog: true
series: "Spring 심화"
keywords: "spring, transaction, TransactionSynchronizationManager, TransactionalEventListener, afterCommit, outbox, debezium, kafka"
tags:
  - Spring
  - Transaction
  - Backend
  - Java
categories:
  - spring
description: "@Transactional 안에서 메일·Kafka·캐시 같은 부수 효과를 실행할 때 생기는 문제를 TransactionSynchronizationManager, @TransactionalEventListener의 phase, AFTER_COMMIT 리스너의 DB 쓰기 함정, 트랜잭셔널 아웃박스 패턴 순서로 정리합니다."
---

## 들어가며

주문을 저장하고, 확인 메일을 보내고, Kafka에 `OrderPlaced` 이벤트를 발행한다. 이 세 가지를 `@Transactional` 메서드 하나에 넣으면 코드는 깔끔해 보인다. 하지만 DB 트랜잭션이 되돌릴 수 있는 것은 **DB 안의 변경뿐**이다. 메일 서버, Kafka 브로커, Redis는 Spring 트랜잭션에 참여하지 않는다.

이 글은 그 경계에서 생기는 문제를 다룬다.

- Spring이 트랜잭션 자원과 콜백을 스레드에 묶는 방식(`TransactionSynchronizationManager`)
- `@EventListener`와 `@TransactionalEventListener`의 차이, 그리고 각 `phase`가 실제로 실행되는 시점
- `AFTER_COMMIT` 리스너에서 DB에 쓰면 조용히 사라지는 함정과 해결법
- 커밋 후 훅으로도 막을 수 없는 유실, 그리고 **트랜잭셔널 아웃박스(Transactional Outbox)** 패턴

전파 레벨(`REQUIRED`, `REQUIRES_NEW` 등)은 [Spring 트랜잭션 전파 레벨 완전 정복](/2026/04/04/spring-transaction-propagation/)에서, `@Transactional`이 프록시로 동작하는 원리는 [Spring AOP 내부 동작 원리](/2026/04/03/spring-aop-internals/)에서 다뤘다. 이 글은 두 내용을 안다고 가정한다.

> **확인한 버전**: API 시그니처, 기본값, 예외 처리 방식은 Spring Framework **6.2.12** 소스와 Javadoc(`spring-tx` 모듈)으로 확인했다. Spring Boot 3.x(Spring Framework 6.x) 기준이다. 6.1 이후 패치 버전마다 달라진 동작(리스너의 `@Transactional` 검사 규칙)은 해당 절에 버전별로 표시했다.

---

## 문제: 트랜잭션 밖의 부수 효과

다음 코드는 흔히 볼 수 있는 형태다.

```java
@Service
@RequiredArgsConstructor
public class OrderService {

    private final OrderRepository orderRepository;
    private final StockService stockService;
    private final MailSender mailSender;
    private final KafkaTemplate<String, String> kafkaTemplate;

    @Transactional
    public Long placeOrder(PlaceOrderCommand command) {
        Order order = orderRepository.save(Order.create(command));

        mailSender.send(OrderMail.confirmation(order));             // ① 메일 발송
        kafkaTemplate.send("order-events", order.getId().toString(),
                OrderJson.placed(order));                            // ② 이벤트 발행

        stockService.decrease(command.productId(), command.quantity()); // ③ 재고 부족 → 예외
        return order.getId();
    }
}
```

③에서 예외가 나면 주문 INSERT는 롤백된다. 하지만 ①의 메일은 이미 고객에게 갔고, ②의 이벤트는 이미 브로커에 있다. 존재하지 않는 주문에 대한 메일과 이벤트, 즉 **유령 부수 효과**가 남는다. 캐시 무효화도 같다. 커밋 전에 캐시를 지우면, 커밋 전에 들어온 다른 요청이 옛 값을 다시 캐시에 채울 수 있다.

반대 방향의 실패도 있다. 부수 효과를 커밋 뒤로 미루면 유령은 사라진다. 하지만 이번에는 **커밋은 성공했는데 이벤트가 나가지 않는** 경우가 생긴다. 이 글의 뒷부분은 이 문제를 다룬다.

정리하면 우리가 원하는 것은 두 가지다.

1. 롤백된 트랜잭션의 부수 효과는 실행되지 않는다.
2. 커밋된 트랜잭션의 부수 효과는 반드시 실행된다.

1번은 Spring의 트랜잭션 동기화로 해결된다. 2번은 동기화만으로는 해결되지 않는다.

---

## 스레드에 묶이는 트랜잭션: TransactionSynchronizationManager

`@Transactional` 메서드 안에서 `JdbcTemplate`과 JPA 리포지토리가 같은 커넥션을 쓰는 이유는 무엇일까? 트랜잭션 매니저가 트랜잭션을 시작할 때 커넥션(JPA라면 `EntityManager`)을 **현재 스레드에 바인딩**하기 때문이다. 그 저장소가 `TransactionSynchronizationManager`다.

`TransactionSynchronizationManager`는 모든 상태를 `ThreadLocal`로 들고 있다. 6.2.12 소스의 필드는 다음과 같다.

| ThreadLocal | 담는 것 |
|-------------|---------|
| `resources` | `DataSource` → `ConnectionHolder`, `EntityManagerFactory` → `EntityManagerHolder` 같은 자원 맵 |
| `synchronizations` | 등록된 `TransactionSynchronization` 콜백 집합 |
| `currentTransactionName` | 현재 트랜잭션 이름 |
| `currentTransactionReadOnly` | 읽기 전용 여부 |
| `currentTransactionIsolationLevel` | 격리 수준 |
| `actualTransactionActive` | 실제 트랜잭션 진행 여부 |

여기서 두 가지 결과가 나온다.

- **같은 스레드 안에서만 트랜잭션이 공유된다.** `@Async`나 `CompletableFuture.supplyAsync()`로 넘어간 다른 스레드에서는 이 `ThreadLocal`이 비어 있다. 따라서 그 스레드의 코드는 원래 트랜잭션에 참여하지 않는다.
- **트랜잭션 생명주기에 콜백을 걸 수 있다.** `synchronizations`에 등록한 객체는 커밋과 롤백 시점에 트랜잭션 매니저가 호출한다.

### TransactionSynchronization 콜백

`TransactionSynchronization` 인터페이스는 Spring 5.3부터 모든 메서드에 `default` 구현이 있다. 그래서 필요한 것만 오버라이드하면 된다(예전의 `TransactionSynchronizationAdapter`는 더 이상 필요 없다). 커밋 경로에서 중요한 메서드는 네 개다.

| 콜백 | 시점 | 예외가 나면 |
|------|------|-------------|
| `beforeCommit(boolean readOnly)` | 커밋 직전. 이후에도 롤백될 수 있다 | 호출자에게 전파되고 트랜잭션이 **롤백된다** |
| `beforeCompletion()` | 커밋/롤백 직전. 결과와 관계없이 호출된다 | 로그만 남고 전파되지 않는다 |
| `afterCommit()` | 커밋 **성공 후** | 호출자에게 전파된다. 단, 커밋은 이미 끝났다 |
| `afterCompletion(int status)` | 커밋/롤백 후 | 로그만 남고 전파되지 않는다 |

`afterCompletion`의 `status`는 `STATUS_COMMITTED`(0), `STATUS_ROLLED_BACK`(1), `STATUS_UNKNOWN`(2) 중 하나다.

`AbstractPlatformTransactionManager.processCommit()`의 호출 순서를 그림으로 보면 다음과 같다.

```
@Transactional 메서드 정상 종료
        │
        ▼
 triggerBeforeCommit      → beforeCommit(readOnly)
 triggerBeforeCompletion  → beforeCompletion()
        │
 doCommit                 ← 실제 DB COMMIT
        │
 triggerAfterCommit       → afterCommit()
 triggerAfterCompletion   → afterCompletion(STATUS_COMMITTED)
        │
 cleanupAfterCompletion   ← 여기서야 커넥션/EntityManager가 스레드에서 풀린다
```

마지막 줄이 중요하다. `afterCommit`과 `afterCompletion`이 실행되는 동안에도 **자원은 아직 스레드에 묶여 있다.** 뒤에서 다룰 함정이 바로 여기서 생긴다.

### 직접 등록하기

이벤트 인프라 없이 "커밋되면 메일을 보내라"를 구현하면 다음과 같다.

```java
@Transactional
public Long placeOrder(PlaceOrderCommand command) {
    Order order = orderRepository.save(Order.create(command));
    stockService.decrease(command.productId(), command.quantity());

    OrderMail mail = OrderMail.confirmation(order);
    if (TransactionSynchronizationManager.isSynchronizationActive()) {
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                mailSender.send(mail);  // 커밋이 성공했을 때만 실행된다
            }
        });
    } else {
        mailSender.send(mail);          // 트랜잭션 밖에서 호출된 경우
    }
    return order.getId();
}
```

`isSynchronizationActive()`로 먼저 확인하는 이유가 있다. 동기화가 활성화되지 않은 상태에서 `registerSynchronization()`을 호출하면 `IllegalStateException("Transaction synchronization is not active")`이 발생한다.

이 방식은 동작한다. 하지만 비즈니스 코드에 트랜잭션 인프라가 섞인다. Spring은 같은 일을 이벤트로 표현할 수 있게 해 준다.

---

## @EventListener vs @TransactionalEventListener

먼저 이벤트를 발행한다. Spring 4.2부터는 `ApplicationEvent`를 상속하지 않은 임의의 객체(예: `record`)도 이벤트로 쓸 수 있다.

```java
public record OrderPlacedEvent(Long orderId, String email) {}
```

```java
@Service
@RequiredArgsConstructor
public class OrderService {

    private final OrderRepository orderRepository;
    private final StockService stockService;
    private final ApplicationEventPublisher eventPublisher;

    @Transactional
    public Long placeOrder(PlaceOrderCommand command) {
        Order order = orderRepository.save(Order.create(command));
        stockService.decrease(command.productId(), command.quantity());

        eventPublisher.publishEvent(new OrderPlacedEvent(order.getId(), command.email()));
        return order.getId();
    }
}
```

### @EventListener: 지금, 같은 스레드에서

```java
@Component
public class OrderMailListener {

    @EventListener
    public void on(OrderPlacedEvent event) {
        mailSender.send(OrderMail.confirmation(event.orderId(), event.email()));
    }
}
```

기본 `ApplicationEventMulticaster`는 리스너를 **동기적으로**, `publishEvent()`를 호출한 바로 그 시점에 같은 스레드에서 실행한다. 리스너는 발행자의 트랜잭션 안에서 돈다. 따라서 다음과 같은 특징이 있다.

- 발행 이후에 예외가 나서 롤백되면, 메일은 이미 나간 뒤다. 처음 예제와 같은 문제가 생긴다.
- 리스너에서 던진 예외는 `publishEvent()`로 전파되어 발행자의 트랜잭션을 롤백시킬 수 있다.

`@EventListener`가 유용한 경우는 따로 있다. 발행자와 같은 트랜잭션 안에서 **함께 커밋되거나 함께 롤백되어야 하는** DB 작업을 다른 모듈로 분리할 때다.

### @TransactionalEventListener: 트랜잭션 단계에 맞춰

```java
@Component
public class OrderMailListener {

    @TransactionalEventListener   // phase 기본값 = AFTER_COMMIT
    public void on(OrderPlacedEvent event) {
        mailSender.send(OrderMail.confirmation(event.orderId(), event.email()));
    }
}
```

`@TransactionalEventListener`는 이벤트를 받는 즉시 리스너를 실행하지 않는다. 대신 현재 트랜잭션에 `TransactionSynchronization`을 하나 등록하고, 지정한 단계가 되면 실행한다. 앞에서 손으로 쓴 `registerSynchronization` 코드를 프레임워크가 대신 해 주는 셈이다.

6.2.12 기준 속성은 다음과 같다.

| 속성 | 기본값 | 의미 |
|------|--------|------|
| `phase` | `TransactionPhase.AFTER_COMMIT` | 이벤트를 처리할 트랜잭션 단계 |
| `fallbackExecution` | `false` | 진행 중인 트랜잭션이 없을 때도 처리할지 여부 |
| `value` / `classes` | `{}` | 처리할 이벤트 타입 |
| `condition` | `""` | SpEL 조건. 비어 있으면 항상 처리한다 |
| `id` | `""` | 리스너 식별자(5.3+). 기본값은 메서드의 전체 시그니처 |

### 네 가지 phase가 실제로 실행되는 곳

`TransactionalApplicationListenerSynchronization` 소스를 보면 각 phase가 어느 콜백에 연결되는지 정확히 알 수 있다.

| phase | 실제 실행 위치 | 리스너 예외 |
|-------|----------------|-------------|
| `BEFORE_COMMIT` | `beforeCommit()` | 발행자에게 전파되고 **트랜잭션이 롤백된다** |
| `AFTER_COMMIT` | `afterCompletion(status)`에서 `status == STATUS_COMMITTED`일 때 | 로그만 남고 전파되지 않는다 |
| `AFTER_ROLLBACK` | `afterCompletion(status)`에서 `status == STATUS_ROLLED_BACK`일 때 | 로그만 남고 전파되지 않는다 |
| `AFTER_COMPLETION` | `afterCompletion(status)`, 결과와 관계없이 | 로그만 남고 전파되지 않는다 |

여기에는 직관과 다른 점이 하나 있다. **`AFTER_COMMIT`은 `afterCommit()`이 아니라 `afterCompletion()`에서 실행된다.** `TransactionPhase.AFTER_COMMIT`의 Javadoc도 이를 명시한다. "`AFTER_COMPLETION`의 특수화이므로 `AFTER_COMPLETION`과 같은 순서로 실행된다(`afterCommit()`이 아니라)." 실무에서는 두 가지 결과가 나온다.

- `AFTER_COMMIT` 리스너가 실패해도 발행자는 알 수 없다. 메서드는 정상적으로 반환되고, 예외는 로그에 한 줄 남을 뿐이다. 메일 발송 실패를 놓치지 않으려면 리스너 안에서 직접 처리(재시도, 실패 기록)해야 한다.
- 순서를 정하려면 리스너 메서드에 `@Order`를 붙인다. 같은 단계에서 실행되는 리스너들 사이의 우선순위가 정해진다.

### 트랜잭션이 없으면 이벤트는 버려진다

`@TransactionalEventListener`가 동기화를 등록하는 조건은 `isSynchronizationActive() && isActualTransactionActive()`다. 트랜잭션 밖에서 이벤트를 발행하면 어떻게 될까?

- `fallbackExecution = false`(기본값): 리스너가 **실행되지 않는다.** DEBUG 레벨로 `No transaction is active - skipping ...` 로그가 남을 뿐이다. 실수로 `@Transactional`을 빼거나, self-invocation 때문에 트랜잭션이 걸리지 않으면 메일이 조용히 안 나간다.
- `fallbackExecution = true`: 트랜잭션이 없으면 즉시 실행한다. phase가 `AFTER_ROLLBACK`이면 WARN 로그를 남긴 뒤 실행한다.

```java
@TransactionalEventListener(fallbackExecution = true)
public void on(OrderPlacedEvent event) { ... }
```

`fallbackExecution = true`는 "트랜잭션 없이 호출되는 경로도 있다"는 것을 알고 있을 때만 쓴다. 단순히 리스너가 실행되지 않는다고 켜면, 트랜잭션 경계가 깨진 진짜 원인이 가려진다.

---

## 함정: AFTER_COMMIT 리스너에서 DB에 쓰기

"주문이 커밋되면 알림 발송 이력을 저장한다"를 이렇게 구현했다고 하자.

```java
@Component
@RequiredArgsConstructor
public class NotificationListener {

    private final NotificationLogRepository notificationLogRepository;

    @TransactionalEventListener
    public void on(OrderPlacedEvent event) {
        notificationLogRepository.save(NotificationLog.orderPlaced(event.orderId()));
        // 예외도 없고 로그에도 문제가 없다. 그런데 DB에 행이 없다.
    }
}
```

`save()`는 에러 없이 끝난다. 그런데 테이블에는 아무것도 없다. 원인은 앞에서 본 커밋 순서에 있다.

```
doCommit                  ← 주문 트랜잭션 COMMIT 완료
triggerAfterCompletion
   └─ 리스너 실행
        └─ repository.save()  @Transactional(REQUIRED)
             └─ 스레드에 아직 EntityManager/커넥션이 묶여 있음
             └─ "기존 트랜잭션이 있다" → 참여
             └─ 이 트랜잭션은 커밋을 다시 하지 않는다
cleanupAfterCompletion    ← 자원 해제. 변경 사항은 커밋되지 않은 채 버려진다
```

`SimpleJpaRepository.save()`의 `@Transactional`은 전파 레벨이 `REQUIRED`다. 아직 스레드에 묶여 있는 자원을 보고 "진행 중인 트랜잭션"에 참여한다. 하지만 그 트랜잭션은 이미 커밋 단계를 지났으므로 다시 커밋하지 않는다. Javadoc은 이를 이렇게 설명한다. "트랜잭션 자원이 아직 활성 상태이고 접근 가능하므로, 이 시점에 실행되는 데이터 접근 코드는 원래 트랜잭션에 '참여'하지만 변경 사항은 커밋되지 않는다." ID 생성 전략에 따라 INSERT SQL이 로그에 찍힐 수도 있다. 그래도 그 뒤에 커밋은 오지 않는다.

### 해결: REQUIRES_NEW

같은 Javadoc이 해법도 제시한다. "여기서 호출하는 모든 트랜잭션 작업에는 `PROPAGATION_REQUIRES_NEW`를 사용하라."

```java
@Component
@RequiredArgsConstructor
public class NotificationListener {

    private final NotificationLogRepository notificationLogRepository;

    @TransactionalEventListener
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void on(OrderPlacedEvent event) {
        notificationLogRepository.save(NotificationLog.orderPlaced(event.orderId()));
    }
}
```

`REQUIRES_NEW`는 묶여 있던 자원을 보류(suspend)하고 새 커넥션으로 새 트랜잭션을 시작한 뒤 커밋한다. 동작 방식과 커넥션을 하나 더 쓰는 비용은 [트랜잭션 전파 레벨 글의 REQUIRES_NEW 절](/2026/04/04/spring-transaction-propagation/)에서 다뤘다. 커넥션 풀이 작다면 피크 시간에 리스너 하나당 커넥션 두 개가 잡힌다는 점을 계산에 넣어야 한다.

리스너 메서드에 `@Transactional`을 붙여도 적용되는 이유는, 이벤트 멀티캐스터가 리스너 빈을 **프록시를 통해** 호출하기 때문이다. 같은 클래스 안에서 다른 메서드를 직접 호출하면 [self-invocation 문제](/2026/04/03/spring-aop-internals/)로 무시된다.

### Spring 6.1부터: 잘못된 조합은 기동 시점에 실패한다

Spring Framework 6.1(Spring Boot 3.2)부터는 이 함정을 컨테이너가 일부 막아 준다. `@EnableTransactionManagement`(Boot가 자동으로 켠다)가 등록하는 `RestrictedTransactionalEventListenerFactory`가 `@TransactionalEventListener` 메서드에 붙은 `@Transactional`을 검사한다. 허용하지 않는 조합이면 다음 예외로 기동에 실패한다(6.1.3 이후 메시지).

```
IllegalStateException: @TransactionalEventListener method must not be annotated with
@Transactional unless when declared as REQUIRES_NEW or NOT_SUPPORTED: ...
```

검사 규칙은 **패치 버전마다 다르다.** 각 태그의 `RestrictedTransactionalEventListenerFactory.java`를 비교한 결과는 다음과 같다.

| Spring Framework | 허용하는 전파 레벨 | 클래스 레벨 `@Transactional` 검사 | `BEFORE_COMMIT` 리스너 |
|------------------|--------------------|-----------------------------------|------------------------|
| 6.1.0 ~ 6.1.2 | `REQUIRES_NEW`만 | 안 함 | 같은 규칙으로 검사(위반 시 실패) |
| 6.1.3 ~ 6.1.x | `REQUIRES_NEW`, `NOT_SUPPORTED` | 안 함 | 같은 규칙으로 검사(위반 시 실패) |
| 6.2.0 ~ 6.2.9 | `REQUIRES_NEW`, `NOT_SUPPORTED` | **함** | 같은 규칙으로 검사(위반 시 실패) |
| 6.2.10 이상 | `REQUIRES_NEW`, `NOT_SUPPORTED` | 함 | **검사하지 않음** |

실무에서 기억할 점은 세 가지다.

- 메서드에 `@Transactional`(기본 `REQUIRED`)을 붙이는 실수는 6.1 이상에서 기동 시점에 잡힌다.
- **6.1.x(Spring Boot 3.2/3.3)에서는 클래스 레벨 `@Transactional`을 보지 않는다.** 리스너 클래스에 `@Transactional`이 붙어 있으면 `REQUIRED`라도 기동은 통과한다. 그리고 앞의 함정대로 쓰기가 조용히 사라진다.
- 리스너에 `@Transactional`을 **아예 안 붙이고** 리포지토리를 호출하는 경우(위의 첫 번째 예제)는 어느 버전에서도 검사하지 않는다. 이 경우는 여전히 조용히 실패한다.

---

## @Async와 함께 쓸 때

메일 발송처럼 느린 작업이 요청 스레드를 붙잡지 않게 하려고 `@Async`를 함께 쓰는 경우가 많다.

```java
@Configuration
@EnableAsync
public class AsyncConfig { }
```

```java
@Component
public class OrderMailListener {

    @Async
    @TransactionalEventListener
    public void on(OrderPlacedEvent event) {
        mailSender.send(OrderMail.confirmation(event.orderId(), event.email()));
    }
}
```

실행 흐름은 다음과 같다. 커밋이 끝나고 `afterCompletion`에서 리스너가 호출된다. 이 호출이 `@Async` 프록시를 거치면서 작업이 executor에 제출되고, 요청 스레드는 바로 반환된다. 이때 알아 둘 점이 있다.

- **다른 스레드에는 원래 트랜잭션이 없다.** `ThreadLocal`이 비어 있으므로, 앞의 "커밋되지 않는 쓰기" 함정은 생기지 않는다. 대신 리스너에서 DB에 쓰려면 새 트랜잭션이 필요하다. 6.1+ 제약 때문에 `@Transactional(propagation = REQUIRES_NEW)`로 선언하는 것이 자연스럽다.
- **엔티티 대신 ID를 이벤트에 담는다.** 원래 영속성 컨텍스트는 이미 닫혔다. 이벤트에 엔티티를 담아 넘기면 지연 로딩에서 `LazyInitializationException`이 날 수 있다. ID만 넘기고 리스너에서 다시 조회하는 편이 안전하다.
- **예외는 발행자에게 돌아오지 않는다.** 반환 타입이 `void`인 `@Async` 메서드의 예외는 `AsyncUncaughtExceptionHandler`로 간다. 기본 구현은 로그만 남긴다.
- **executor 큐는 메모리에 있다.** 커밋 직후 큐에 들어간 작업은 애플리케이션이 재시작되면 사라진다.

마지막 항목이 다음 절의 출발점이다.

---

## AFTER_COMMIT도 "전달 보장"은 아니다

`@TransactionalEventListener(AFTER_COMMIT)`은 "롤백된 트랜잭션의 부수 효과는 실행하지 않는다"(목표 1)를 깔끔하게 해결한다. 하지만 "커밋된 트랜잭션의 부수 효과는 반드시 실행한다"(목표 2)는 보장하지 못한다.

```
DB COMMIT 성공
      │
      ├── ✗ 여기서 프로세스가 죽는다 (배포, OOM, kill -9, 노드 장애)
      │
      ▼
afterCompletion → 리스너 → kafkaTemplate.send()
                                 ├── ✗ 브로커 연결 실패 / 타임아웃
                                 └── ✗ 예외 발생 → 로그만 남는다
```

커밋과 발행은 서로 다른 시스템에 대한 두 번의 쓰기다. 어느 순서로 하든 그 사이에서 실패할 수 있다. 이른바 **dual write 문제**다. 커밋 전에 보내면 유령 이벤트가, 커밋 후에 보내면 유실된 이벤트가 생긴다. DB와 브로커를 하나의 분산 트랜잭션(XA/2PC)으로 묶는 방법도 있다. 하지만 Kafka는 XA에 참여하지 않으며, 2PC는 운영 부담이 크다. 그래서 실무에서 흔히 쓰는 방법은 다른 쪽이다. **쓰기를 하나로 줄이는 것**이다.

---

## 트랜잭셔널 아웃박스 패턴

아이디어는 단순하다. 이벤트를 브로커에 직접 보내지 않는다. 대신 **비즈니스 데이터와 같은 DB, 같은 트랜잭션 안에서 `outbox` 테이블에 기록한다.** 그러면 커밋되면 둘 다 남고, 롤백되면 둘 다 사라진다. 원자성 문제가 DB 하나의 로컬 트랜잭션으로 줄어든다. 브로커로 보내는 일은 별도의 **릴레이(relay)**가 outbox를 읽어서 처리한다.

```
┌────────── 하나의 로컬 트랜잭션 ──────────┐
│  INSERT INTO orders ...                  │
│  INSERT INTO outbox_event ...            │
└───────────────── COMMIT ─────────────────┘
                     │
        릴레이가 outbox_event를 읽음
        (폴링 또는 CDC)
                     │
                     ▼
               Kafka 토픽 ──→ 컨슈머 (멱등 처리)
```

### 1) outbox 테이블과 같은 트랜잭션에서 쓰기

PostgreSQL 기준 예시다.

```sql
CREATE TABLE outbox_event (
    id             BIGSERIAL    PRIMARY KEY,
    event_id       UUID         NOT NULL UNIQUE,
    aggregate_type VARCHAR(100) NOT NULL,
    aggregate_id   VARCHAR(100) NOT NULL,
    event_type     VARCHAR(100) NOT NULL,
    payload        JSONB        NOT NULL,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
    published_at   TIMESTAMPTZ
);

CREATE INDEX idx_outbox_unpublished ON outbox_event (id) WHERE published_at IS NULL;
```

```java
@Service
@RequiredArgsConstructor
public class OrderService {

    private final OrderRepository orderRepository;
    private final StockService stockService;
    private final OutboxRepository outboxRepository;
    private final ObjectMapper objectMapper;

    @Transactional
    public Long placeOrder(PlaceOrderCommand command) throws JsonProcessingException {
        Order order = orderRepository.save(Order.create(command));
        stockService.decrease(command.productId(), command.quantity());

        String payload = objectMapper.writeValueAsString(
                new OrderPlacedEvent(order.getId(), command.email()));
        outboxRepository.save(OutboxEvent.of(
                "Order", order.getId().toString(), "OrderPlaced", payload));
        return order.getId();
    }
}
```

`outboxRepository.save()`는 `placeOrder`의 트랜잭션(`REQUIRED`)에 참여한다. 그래서 주문과 outbox 행은 함께 커밋되거나 함께 롤백된다. 서비스 코드에서 outbox를 직접 다루기 싫다면, 도메인 이벤트를 발행하고 `@TransactionalEventListener(phase = BEFORE_COMMIT)` 리스너에서 outbox에 기록하는 방법도 있다. `BEFORE_COMMIT`은 아직 커밋 전이므로 같은 트랜잭션에 참여하고, 리스너에서 예외가 나면 전체가 롤백된다. 이때 리스너에는 `@Transactional`을 붙이지 않는다. 발행자의 트랜잭션에 그대로 참여하면 되기 때문이다. 6.2.10 이상에서는 `RestrictedTransactionalEventListenerFactory`가 `BEFORE_COMMIT` 리스너를 검사하지 않는다. 6.2.9 이하에서는 `BEFORE_COMMIT` 리스너에 `@Transactional`(`REQUIRED`)을 붙이면 기동에 실패한다.

> `jsonb` 컬럼에 문자열을 매핑하려면 Hibernate 6의 `@JdbcTypeCode(SqlTypes.JSON)`을 쓰거나 컬럼을 `TEXT`로 두면 된다. 예제에서는 엔티티 코드를 생략했다.

### 2) 릴레이 A: 폴링 퍼블리셔

가장 단순한 릴레이는 주기적으로 미발행 행을 읽어 보내는 스케줄러다(`@EnableScheduling` 필요).

```java
public interface OutboxRepository extends JpaRepository<OutboxEvent, Long> {

    @Query(value = """
            SELECT * FROM outbox_event
            WHERE published_at IS NULL
            ORDER BY id
            LIMIT :limit
            FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    List<OutboxEvent> lockUnpublished(@Param("limit") int limit);
}
```

```java
@Component
@RequiredArgsConstructor
public class OutboxRelay {

    private final OutboxRepository outboxRepository;
    private final KafkaTemplate<String, String> kafkaTemplate;

    @Scheduled(fixedDelay = 1000)
    @Transactional
    public void relay() {
        for (OutboxEvent e : outboxRepository.lockUnpublished(100)) {
            ProducerRecord<String, String> record = new ProducerRecord<>(
                    "order-events", e.getAggregateId(), e.getPayload());
            record.headers().add("eventId", e.getEventId().toString().getBytes(StandardCharsets.UTF_8));

            kafkaTemplate.send(record).join();  // 브로커 ack까지 대기. 실패하면 예외 → 롤백
            e.markPublished();                  // published_at = now()
        }
    }
}
```

이 코드에서 짚어 볼 점은 다음과 같다.

- **`FOR UPDATE SKIP LOCKED`**: 인스턴스가 여러 대여도 같은 행을 동시에 집지 않는다. PostgreSQL 9.5+, MySQL 8.0.1+에서 지원한다.
- **`send(...).join()`**: Spring Kafka 3.x의 `send()`는 `CompletableFuture<SendResult>`를 반환한다. 브로커 확인을 받은 뒤에만 `published_at`을 찍어야 한다.
- **at-least-once**: Kafka 전송은 성공했는데 DB 커밋 직전에 죽으면, 다음 주기에 같은 이벤트를 다시 보낸다. 중복은 생길 수 있지만 유실은 없다. 그래서 컨슈머의 멱등 처리가 필수다.
- **트레이드오프**: 위 코드는 Kafka 전송 동안 DB 트랜잭션과 행 잠금을 잡고 있다. 배치 크기를 작게 유지해야 한다. 순서도 주의해야 한다. 배치 중간 하나가 실패하면 배치 전체가 롤백되어 재전송된다. 여러 인스턴스가 `SKIP LOCKED`로 나눠 가지면 같은 aggregate의 이벤트 순서가 뒤바뀔 수 있다. aggregate 단위 순서가 중요하다면 릴레이를 한 인스턴스로 제한하거나 aggregate 기준으로 파티셔닝한다.
- **정리 작업**: 발행이 끝난 행은 계속 쌓인다. 보관 기간을 정해 지우거나 파티션 단위로 버리는 작업이 따로 필요하다.

### 3) 릴레이 B: CDC(Debezium)

폴링 대신 DB의 변경 로그(PostgreSQL WAL, MySQL binlog)를 읽는 **CDC(Change Data Capture)**를 쓸 수도 있다. Debezium이 대표적이다. Debezium 커넥터가 `outbox_event`의 INSERT를 변경 로그에서 읽어 Kafka로 보낸다. Debezium은 outbox 전용 변환기(Outbox Event Router SMT)를 제공한다. 이 변환기는 aggregate 타입에 따라 토픽을 라우팅하고, payload를 메시지 본문으로 펼친다.

단, SMT의 **기본값은 이 글의 스키마와 다르다.** 기본 설정은 컬럼 `id`/`aggregatetype`/`aggregateid`/`payload`를 가정한다. 토픽은 `outbox.event.${aggregatetype 값}`으로 정하고, 이벤트 ID는 `id`라는 이름의 헤더에 넣는다. 설정 없이 붙이면 `order-events` 토픽에는 아무것도 오지 않는다. 메시지를 받더라도 `eventId` 헤더가 없어서, 아래 컨슈머의 `lastHeader("eventId")`가 `null`을 반환해 `NullPointerException`이 난다. 이 글의 스키마와 컨슈머 계약에 맞추려면 커넥터 설정이 필요하다(옵션 이름은 [Debezium Outbox Event Router 공식 문서](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html) 기준).

```properties
transforms=outbox
transforms.outbox.type=io.debezium.transforms.outbox.EventRouter
transforms.outbox.table.field.event.id=event_id
transforms.outbox.table.field.event.key=aggregate_id
transforms.outbox.table.field.event.payload=payload
transforms.outbox.route.by.field=aggregate_type
transforms.outbox.route.topic.replacement=order-events
transforms.outbox.table.fields.additional.placement=event_id:header:eventId
key.converter=org.apache.kafka.connect.storage.StringConverter
value.converter=org.apache.kafka.connect.storage.StringConverter
```

`table.fields.additional.placement`는 `event_id` 컬럼을 `eventId`라는 별칭의 헤더로 추가한다. 폴링 릴레이가 보내던 헤더 이름과 맞추기 위해서다.

마지막 두 줄은 **키와 값이 폴링 릴레이와 같은 순수 문자열로 나가게 한다.** SMT를 거친 키와 값은 마지막으로 Kafka Connect의 converter를 거쳐 직렬화된다. 워커 설정이 `JsonConverter`라면 `jsonb` payload가 따옴표로 감싼 JSON 문자열이나 `schema`/`payload` 봉투에 담겨 나간다. 그러면 아래 컨슈머의 `objectMapper.readValue(record.value(), OrderPlacedEvent.class)`가 실패한다. 공식 문서는 payload를 실제 JSON 객체로 펼치는 방법도 안내한다(`table.expand.json.payload=true`와 `JsonConverter` 조합). 이 방법을 쓰려면 컨슈머 쪽 역직렬화도 그 형식에 맞춰야 한다.

| | 폴링 퍼블리셔 | CDC(Debezium) |
|--|---------------|---------------|
| 추가 인프라 | 없음(애플리케이션 안의 스케줄러) | Kafka Connect + Debezium 커넥터 |
| 지연 | 폴링 주기만큼 | 변경 로그를 따라가므로 짧다 |
| DB 부하 | 주기적인 SELECT/UPDATE | 변경 로그 읽기. 테이블 조회 없음 |
| 순서 | 동시성 설정에 따라 깨질 수 있다 | 커밋 순서를 따른다 |
| 운영 포인트 | 배치 크기, 잠금 시간, 행 정리 | 복제 슬롯/binlog 보존, 커넥터 오프셋 관리 |
| 행 정리 | `published_at`이 찍힌 행을 주기적으로 삭제 | `published_at`을 쓰지 않는다(SMT는 outbox의 UPDATE를 허용하지 않는다. 기본값 `table.op.invalid.behavior=warn`에서는 경고 로그만 남긴다). INSERT 직후 삭제하거나 주기적으로 삭제한다. SMT는 DELETE 이벤트를 걸러낸다 |
| 전달 보장 | at-least-once | at-least-once |

처음부터 CDC를 도입할 필요는 없다. 폴링으로 시작하고, 지연이나 DB 부하가 실제로 문제가 될 때 CDC로 옮길 수 있다. 위처럼 SMT 옵션으로 컬럼, 토픽, 헤더 이름을 맞추고 converter를 `StringConverter`로 지정하면 outbox 테이블 구조와 컨슈머 쪽 계약을 바꾸지 않아도 된다. 다만 `published_at` 갱신과 행 정리 방식은 바뀐다. 직접 구현하기 전에 Spring Modulith의 Event Publication Registry처럼 이벤트 발행 기록을 DB에 남기는 기존 모듈을 검토해 보는 것도 방법이다.

### 4) 멱등 컨슈머

두 릴레이 모두 **at-least-once**다. 따라서 같은 이벤트가 두 번 이상 올 수 있다고 가정하고 컨슈머를 만들어야 한다. 가장 흔한 방법은 처리한 `event_id`를 비즈니스 변경과 같은 트랜잭션에 기록하는 것이다.

```sql
CREATE TABLE processed_event (
    event_id     UUID        PRIMARY KEY,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

```java
@Component
@RequiredArgsConstructor
public class OrderEventConsumer {

    private final ProcessedEventRepository processedEventRepository;
    private final PointService pointService;
    private final ObjectMapper objectMapper;

    @KafkaListener(topics = "order-events", groupId = "point-service")
    @Transactional
    public void on(ConsumerRecord<String, String> record) throws JsonProcessingException {
        UUID eventId = UUID.fromString(new String(
                record.headers().lastHeader("eventId").value(), StandardCharsets.UTF_8));

        if (processedEventRepository.existsById(eventId)) {
            return;  // 이미 처리한 이벤트
        }
        OrderPlacedEvent event = objectMapper.readValue(record.value(), OrderPlacedEvent.class);
        pointService.accrue(event.orderId());
        processedEventRepository.save(new ProcessedEvent(eventId));
        // 같은 이벤트가 동시에 들어오면 existsById는 둘 다 통과할 수 있다.
        // 최종 방어선은 processed_event의 PK 제약이다. 한쪽이 제약 위반으로 롤백된다.
    }
}
```

`existsById` 검사는 빠른 경로일 뿐이다. 정확성은 `processed_event`의 **기본 키 제약**이 보장한다. 비즈니스 변경 자체가 멱등하다면(예: "상태를 PAID로 설정") 이 테이블 없이도 된다.

이 Kafka 컨슈머 설정과 오프셋 커밋 방식은 [Apache Kafka 입문부터 실전까지](/2026/04/03/kafka-introduction/)를 참고하자. 서비스 여러 개에 걸친 흐름을 이벤트로 엮는 방법은 [MSA 핵심 패턴의 Saga 절](/2026/04/03/msa-patterns/)에서 다룬다. outbox는 Saga의 각 단계가 "로컬 커밋 + 다음 단계로 보낼 이벤트"를 원자적으로 남기는 기반이 된다.

---

## 무엇을 언제 쓸까

| | `@EventListener` | `@TransactionalEventListener` | 트랜잭셔널 아웃박스 |
|--|------------------|-------------------------------|---------------------|
| 실행 시점 | `publishEvent()` 즉시, 같은 스레드 | 지정한 phase(기본 커밋 후) | 커밋 후, 릴레이가 비동기로 |
| 롤백 시 부수 효과 | **실행된다**(이미 실행됨) | 실행되지 않는다(`AFTER_COMMIT`) | 실행되지 않는다(outbox 행도 롤백) |
| 커밋 후 전달 보장 | 없음 | 없음. 크래시나 예외 시 유실 | **at-least-once** |
| 리스너 실패의 영향 | 발행자 트랜잭션 롤백 가능 | `AFTER_*`는 로그만 남는다 | 릴레이가 재시도한다 |
| 중복 가능성 | 없음 | 없음 | 있음 → 멱등 컨슈머 필요 |
| 구현 복잡도 | 낮음 | 낮음 | 높음(테이블, 릴레이, 정리, 멱등성) |
| 어울리는 곳 | 같은 트랜잭션 안의 모듈 분리 | 유실돼도 복구 가능한 알림, 캐시 무효화, 로그 | 다른 서비스가 의존하는 도메인 이벤트, 금전/재고 |

판단 기준은 "이 부수 효과가 한 번 유실되면 무슨 일이 생기는가"다. 캐시 무효화가 유실되면 TTL이 지나 회복된다. 환영 메일이 유실되면 불편하지만 치명적이지 않다. 이런 경우에는 `@TransactionalEventListener`로 충분하다. 반면 결제 완료 이벤트가 유실되어 배송 서비스가 주문을 영원히 모른다면 outbox가 필요하다.

---

## 실수 체크리스트

- [ ] `@Transactional` 메서드 안에서 메일, 외부 API, 메시지 발행을 **직접** 호출하고 있지 않은가
- [ ] `@TransactionalEventListener`를 쓰는데 발행 지점에 실제로 트랜잭션이 걸려 있는가. self-invocation이나 `@Transactional` 누락이면 이벤트가 **DEBUG 로그 한 줄만 남기고** 버려진다
- [ ] `fallbackExecution = true`가 트랜잭션 경계 버그를 가리고 있지 않은가
- [ ] `AFTER_COMMIT`/`AFTER_ROLLBACK`/`AFTER_COMPLETION` 리스너에서 DB에 쓰는가. 그렇다면 `@Transactional(propagation = REQUIRES_NEW)`가 붙어 있는가
- [ ] `AFTER_*` 리스너의 예외는 발행자에게 전파되지 않는다. 실패를 리스너 안에서 기록하거나 재시도하고 있는가
- [ ] `BEFORE_COMMIT` 리스너의 예외는 **트랜잭션 전체를 롤백**시킨다. 의도한 동작인가
- [ ] `@Async` 리스너에 엔티티를 넘기고 있지 않은가(ID를 넘기고 다시 조회한다)
- [ ] `REQUIRES_NEW` 리스너 때문에 피크 시간 커넥션 사용량이 두 배가 되어도 풀이 버티는가
- [ ] 유실되면 안 되는 이벤트를 `AFTER_COMMIT` + `kafkaTemplate.send()`로 처리하고 있지 않은가
- [ ] outbox를 쓴다면 컨슈머가 멱등한가, 발행된 행을 정리하는 작업이 있는가

---

## 정리

- DB 트랜잭션은 DB 안의 변경만 되돌린다. 메일, 메시지, 캐시 같은 부수 효과는 트랜잭션 밖에 있다.
- Spring은 커넥션과 콜백을 `TransactionSynchronizationManager`의 `ThreadLocal`에 묶는다. 같은 스레드에서만 트랜잭션이 공유되는 이유가 이것이다.
- `@TransactionalEventListener`는 `TransactionSynchronization` 등록을 선언형으로 바꾼 것이다. 기본 phase는 `AFTER_COMMIT`이고, 실제로는 `afterCompletion()`에서 실행되며, 예외는 전파되지 않는다.
- 커밋 후 단계에서도 자원은 아직 스레드에 묶여 있다. 이때 DB에 쓰면 커밋되지 않는다. `REQUIRES_NEW`를 쓰자. Spring 6.1부터는 잘못된 `@Transactional` 조합을 기동 시점에 막아 준다. 다만 검사 범위는 패치 버전마다 다르다.
- `AFTER_COMMIT`은 "롤백 시 실행 안 함"은 보장하지만 "커밋 시 반드시 실행"은 보장하지 않는다. 그것이 필요하면 outbox 테이블에 같은 트랜잭션으로 기록하고, 릴레이(폴링 또는 CDC)로 at-least-once 발행하며, 컨슈머를 멱등하게 만든다.

---

## 관련 포스트

- [Spring 트랜잭션 전파 레벨 완전 정복](/2026/04/04/spring-transaction-propagation/)
- [Spring AOP 내부 동작 원리](/2026/04/03/spring-aop-internals/)
- [데이터베이스 트랜잭션과 격리 수준](/2026/04/06/database-transaction-isolation/)
- [Apache Kafka 입문부터 실전까지](/2026/04/03/kafka-introduction/)
- [MSA 핵심 패턴 — Circuit Breaker, Gateway, Discovery, Saga](/2026/04/03/msa-patterns/)
