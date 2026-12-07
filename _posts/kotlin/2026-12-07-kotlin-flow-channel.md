---
title: "Kotlin Flow와 Channel"
subtitle: "cold/hot 스트림, StateFlow·SharedFlow, 백프레셔, 연산자 내부"
layout: post
date: "2026-12-07"
author: "DoYoon Kim"
header-style: text
header-bg-css: "linear-gradient(135deg, #1a1a2e 0%, #16213e 50%, #0f3460 100%)"
catalog: true
keywords: "kotlin, flow, channel, stateflow, sharedflow, backpressure, coroutines"
description: "Kotlin Channel과 Flow의 동작 원리를 실행 결과와 함께 정리합니다. 채널 용량과 오버플로 전략, cold Flow의 수집자 주도 실행, flowOn과 예외 투명성, buffer·conflate·collectLatest 백프레셔, SharedFlow·StateFlow와 stateIn/shareIn, 선택 기준표와 흔한 함정까지 다룹니다."
series: "Kotlin 마스터"
series_order: 5
tags:
  - Kotlin
  - Coroutines
  - Flow
  - Concurrency
categories:
  - kotlin
---

suspend 함수는 값을 **하나** 돌려준다. 그런데 백엔드에서 다루는 데이터는 하나로 끝나지 않는 경우가 많다. DB에서 수십만 행을 읽어 흘려보내거나, 메시지 큐에서 이벤트를 계속 받거나, 작업을 여러 워커에 나눠 주는 경우가 그렇다. 이 글은 이런 "여러 값을 시간에 걸쳐 주고받는" 문제를 Kotlin이 어떻게 푸는지 정리한다. 핵심 도구는 **Channel**과 **Flow**다.

`suspend`, `launch`, `CoroutineScope`, Dispatcher 같은 기초는 [Kotlin Coroutines 실전 가이드](/2026/04/01/kotlin-coroutines-guide/)에서 다뤘으므로 여기서는 설명하지 않는다.

> **실행 환경**: 이 글의 예제 중 출력 결과를 붙인 코드는 Kotlin 2.1.20(JVM 17)과 `kotlinx-coroutines-core` 1.10.2로 직접 실행한 결과다. 시간은 100ms 단위로 내림해 표기했고, 실행 환경에 따라 수 ms 차이가 날 수 있다. Spring 예제(8장)는 실행하지 않았다.

예제의 `log()`는 시작 시점부터 경과 시간을 붙여 출력하는 작은 헬퍼다.

```kotlin
val start = System.currentTimeMillis()
fun log(msg: String) = println("[${(System.currentTimeMillis() - start) / 100 * 100}ms] $msg")
```

<br>

## 1. 값 하나로는 부족한 이유

`suspend fun loadAll(): List<User>`는 모든 사용자를 메모리에 모은 뒤에야 반환한다. 이 방식에는 세 가지 한계가 있다.

1. **첫 값이 늦다.** 마지막 행을 읽을 때까지 첫 행도 처리하지 못한다.
2. **메모리를 한꺼번에 쓴다.** 결과 전체가 리스트에 올라간다.
3. **끝이 없는 데이터를 표현할 수 없다.** 이벤트 스트림에는 "전부"라는 시점이 없다.

Kotlin은 이 문제를 두 가지 방식으로 푼다.

| 도구 | 성격 | 한 줄 요약 |
|------|------|-----------|
| `Channel` | **hot** | 코루틴 사이의 통신 통로. 보내는 쪽과 받는 쪽이 따로 살아 있다. |
| `Flow` | **cold** | 값을 만드는 **방법**의 선언. 수집(`collect`)할 때마다 처음부터 실행된다. |

- **hot**: 구독자가 있든 없든 생산자가 자기 생명주기대로 동작한다.
- **cold**: 수집자가 나타나야 생산 코드가 실행되고, 수집자마다 별도로 실행된다.

<br>

## 2. Channel — 코루틴 사이의 통신

### 2.1 send와 receive는 서로를 기다린다

`Channel`은 `BlockingQueue`와 비슷하지만, 스레드를 블로킹하는 대신 **코루틴을 일시 중단**한다. 버퍼가 가득 차면 `send`가 멈추고, 비어 있으면 `receive`가 멈춘다.

```kotlin
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.*

fun main() = runBlocking {
    val ch = Channel<Int>() // 기본값: RENDEZVOUS (버퍼 0)
    launch {
        for (i in 1..3) {
            log("send($i) 시작")
            ch.send(i)
            log("send($i) 완료")
        }
        ch.close()
    }
    delay(300)
    for (x in ch) {            // close될 때까지 receive 반복
        log("receive $x")
        delay(300)
    }
    log("채널 닫힘, 루프 종료")
}
```

```
[0ms] send(1) 시작
[300ms] receive 1
[300ms] send(1) 완료
[300ms] send(2) 시작
[600ms] receive 2
[600ms] send(2) 완료
[600ms] send(3) 시작
[900ms] receive 3
[900ms] send(3) 완료
[1200ms] 채널 닫힘, 루프 종료
```

버퍼가 0인 **랑데부(rendezvous)** 채널에서는 `send(1)`이 수신자가 나타나는 300ms까지 멈춘다. 송신자와 수신자가 만나야 값이 건너간다. 생산자는 소비자보다 빨리 갈 수 없다.

### 2.2 용량(capacity)과 오버플로 전략

`Channel(capacity, onBufferOverflow)`의 두 인자로 버퍼 동작이 정해진다.

| 용량 상수 | 값 | 동작 |
|-----------|----|------|
| `RENDEZVOUS` | `0` | 버퍼 없음. 기본값. |
| `BUFFERED` | `-2` | 기본 크기 버퍼. JVM에서는 64이며 `kotlinx.coroutines.channels.defaultBuffer` 시스템 프로퍼티로 바꿀 수 있다. |
| `UNLIMITED` | `Int.MAX_VALUE` | 사실상 무제한. `send`가 멈추지 않는 대신 메모리가 계속 늘 수 있다. |
| `CONFLATED` | `-1` | 최신 값 하나만 유지. 새 값이 오면 이전 값을 버린다. |

`onBufferOverflow`는 버퍼가 가득 찼을 때의 동작이다. 기본값 `SUSPEND`는 `send`를 멈추고, `DROP_OLDEST`는 가장 오래된 값을, `DROP_LATEST`는 지금 보내려던 값을 버린다.

수신자 없이 `trySend`(멈추지 않는 send)로 1~5를 넣은 뒤 남은 값을 꺼내 보면 차이가 바로 보인다.

```kotlin
fun show(name: String, ch: Channel<Int>) {
    val r = (1..5).map { ch.trySend(it).isSuccess }
    ch.close()
    val got = mutableListOf<Int>()
    while (true) { got += ch.tryReceive().getOrNull() ?: break }
    println("$name trySend=$r 받은값=$got")
}

show("RENDEZVOUS", Channel(Channel.RENDEZVOUS))
show("capacity=2", Channel(2))
show("CONFLATED", Channel(Channel.CONFLATED))
show("2+DROP_OLDEST", Channel(2, BufferOverflow.DROP_OLDEST))
show("2+DROP_LATEST", Channel(2, BufferOverflow.DROP_LATEST))
show("UNLIMITED", Channel(Channel.UNLIMITED))
```

```
RENDEZVOUS trySend=[false, false, false, false, false] 받은값=[]
capacity=2 trySend=[true, true, false, false, false] 받은값=[1, 2]
CONFLATED trySend=[true, true, true, true, true] 받은값=[5]
2+DROP_OLDEST trySend=[true, true, true, true, true] 받은값=[4, 5]
2+DROP_LATEST trySend=[true, true, true, true, true] 받은값=[1, 2]
UNLIMITED trySend=[true, true, true, true, true] 받은값=[1, 2, 3, 4, 5]
```

- `SUSPEND` 전략에서 버퍼가 가득 차면 `trySend`는 실패를 돌려준다(`send`였다면 멈췄을 지점이다).
- `DROP_*` 전략에서는 `trySend`가 항상 성공한다. 대신 **값이 조용히 사라진다.**
- `Channel(Channel.BUFFERED)`에 같은 방식으로 넣어 보면 64개까지 멈추지 않고 들어간다.

### 2.3 close와 cancel

| 연산 | 의미 | 이미 버퍼에 있는 값 |
|------|------|---------------------|
| `close()` | "더 보낼 값이 없다"는 표시. 이후 `send`는 `ClosedSendChannelException`. | 수신자가 끝까지 받을 수 있다. 다 받으면 `for` 루프가 끝난다. |
| `cancel()` | 수신 쪽에서 "더 받지 않겠다"는 표시. | 버린다. |

닫힌 채널에서 `receive()`를 호출하면 `ClosedReceiveChannelException`이 난다. 예외 대신 결과로 받고 싶다면 `receiveCatching()`을 쓴다. 닫힌 빈 채널에서는 `Closed(null)` 결과가 돌아온다.

채널을 닫지 않으면 `for (x in ch)`로 기다리는 수신 코루틴은 영원히 멈춰 있다. "누가 닫을 책임을 지는가"를 정해 두는 것이 Channel 설계의 핵심이다.

### 2.4 produce와 fan-out / fan-in

`produce`는 코루틴 하나를 띄워 채널에 값을 보내고, 블록이 끝나면 **채널을 자동으로 닫는** 빌더다. 반환 타입이 `ReceiveChannel`이라서 받는 쪽은 보낼 수 없다.

하나의 채널을 여러 코루틴이 `receive`하면 각 원소는 **한 코루틴만** 받는다(fan-out). 반대로 여러 코루틴이 한 채널로 `send`하면 결과가 한곳으로 모인다(fan-in).

```kotlin
fun CoroutineScope.produceJobs(): ReceiveChannel<Int> = produce {
    for (id in 1..6) send(id)
}   // 블록 종료 시 자동 close

fun main() = runBlocking {
    val jobs = produceJobs()
    val results = Channel<String>()
    val workers = List(3) { w ->
        launch {
            for (id in jobs) {                  // fan-out: 작업 분배
                delay(100L * (w + 1))           // 워커마다 속도가 다름
                results.send("worker$w → job$id")   // fan-in: 결과 수집
            }
        }
    }
    launch { workers.joinAll(); results.close() } // 모든 워커가 끝나면 닫기
    for (r in results) println(r)
}
```

```
worker0 → job1
worker1 → job2
worker0 → job4
worker2 → job3
worker0 → job6
worker1 → job5
```

가장 빠른 `worker0`가 작업 3개를 처리했다. 채널이 **먼저 비는 워커에게 다음 작업을 주기** 때문에 별도의 부하 분산 코드가 없어도 된다. 결과 채널을 닫는 책임은 "모든 워커의 종료를 기다리는 코루틴"에 두었다.

<br>

## 3. Flow — 수집자가 실행을 끌고 가는 cold 스트림

### 3.1 Flow는 "실행 방법"이다

`flow { ... }` 블록은 호출 시점에 실행되지 않는다. `Flow` 객체는 "수집하면 이렇게 값을 만들어라"라는 **레시피**일 뿐이다. 실제 인터페이스도 작다.

```kotlin
public interface Flow<out T> {
    public suspend fun collect(collector: FlowCollector<T>)
}
public fun interface FlowCollector<in T> {
    public suspend fun emit(value: T)
}
```

`collect`를 호출하면 `flow { }` 블록이 **수집자의 코루틴 안에서** 실행된다. 블록 안의 `emit(value)`는 사실상 수집자의 람다를 **직접 호출**한다. 별도 스레드나 큐가 없다. 그래서 `emit`은 수집자가 그 값을 다 처리한 뒤에야 반환된다.

`map`, `filter` 같은 중간 연산자도 같은 구조다. 업스트림을 수집하면서 변환한 값을 다운스트림으로 `emit`하는 새 Flow를 만들 뿐이다. 개념적으로 `map`은 다음과 같다(실제 구현은 내부 최적화가 더해져 있다).

```kotlin
fun <T, R> Flow<T>.map(transform: suspend (T) -> R): Flow<R> = flow {
    collect { value -> emit(transform(value)) }
}
```

따라서 `flow → map → collect` 체인은 **하나의 코루틴에서 도는 중첩 함수 호출**이다.

### 3.2 타임라인으로 확인하기

```kotlin
fun numbers(): Flow<Int> = flow {
    log("flow 시작")
    for (i in 1..3) {
        delay(100)
        log("emit $i")
        emit(i)
        log("emit $i 반환")
    }
}

fun main() = runBlocking {
    val f = numbers()
    log("flow 생성만 함")
    f.map { log("map $it"); it * 10 }
     .collect { log("collect $it"); delay(200) }
    log("첫 번째 collect 끝")
    f.collect { }
    log("두 번째 collect 끝")
}
```

```
[0ms] flow 생성만 함
[0ms] flow 시작
[100ms] emit 1
[100ms] map 1
[100ms] collect 10
[300ms] emit 1 반환
[400ms] emit 2
[400ms] map 2
[400ms] collect 20
[600ms] emit 2 반환
[700ms] emit 3
[700ms] map 3
[700ms] collect 30
[900ms] emit 3 반환
[900ms] 첫 번째 collect 끝
[900ms] flow 시작
[1000ms] emit 1
[1000ms] emit 1 반환
[1100ms] emit 2
[1100ms] emit 2 반환
[1200ms] emit 3
[1200ms] emit 3 반환
[1200ms] 두 번째 collect 끝
```

출력에서 읽을 수 있는 것은 네 가지다.

1. **`numbers()` 호출만으로는 아무것도 실행되지 않는다.** "flow 시작"은 `collect` 이후에 처음 찍힌다.
2. **값 하나가 끝까지 내려간 뒤 다음 값이 만들어진다.** `emit 1 → map 1 → collect 10` 순서가 지켜지고, `emit 1 반환`은 수집자의 `delay(200)`이 끝난 300ms에야 찍힌다.
3. **생산과 소비가 겹치지 않는다.** 값 하나에 생산 100ms + 소비 200ms가 들고, 3개라서 900ms가 걸렸다.
4. **수집할 때마다 처음부터 다시 실행된다.** 두 번째 `collect`에서 "flow 시작"이 다시 찍힌다. 이것이 cold의 의미다. 두 번째 수집자는 처리가 없으므로 생산 시간 300ms만 들었다.

### 3.3 컨텍스트 보존과 flowOn

Flow는 **컨텍스트 보존(context preservation)** 규칙을 지킨다. `emit`은 수집자가 실행 중인 코루틴 컨텍스트에서만 호출할 수 있다. `flow { }` 안에서 `withContext`로 디스패처를 바꾸고 `emit`하면 런타임에 다음 예외가 난다.

```kotlin
flow { withContext(Dispatchers.IO) { emit(1) } }.collect { }
// IllegalStateException: Flow invariant is violated: ...
```

업스트림의 실행 컨텍스트를 바꾸려면 `flowOn`을 쓴다. `flowOn`은 **자기보다 위쪽(업스트림)** 에만 적용된다.

```kotlin
fun t() = Thread.currentThread().name.substringBefore(" @")

flow { println("emit on ${t()}"); emit(1) }
    .map { println("map on ${t()}"); it }
    .flowOn(Dispatchers.IO)                    // ↑ 여기까지 IO
    .onEach { println("onEach on ${t()}") }    // ↓ 수집자 컨텍스트
    .collect { println("collect on ${t()}") }
```

```
emit on DefaultDispatcher-worker-1
map on DefaultDispatcher-worker-1
onEach on main
collect on main
```

디스패처가 실제로 바뀌면 경계 양쪽의 두 코루틴이 동시에 돌아야 하므로, `flowOn`은 내부적으로 **채널을 끼워 넣는다.** 이때 업스트림과 다운스트림이 각자 진행되며 그 사이에 버퍼가 생긴다(기본 `BUFFERED`). 4장의 `buffer()`와 같은 장치다. 반대로 `flowOn`에 넘긴 컨텍스트가 디스패처를 바꾸지 않으면(예: `CoroutineName`만 추가) 채널 없이 같은 코루틴에서 실행된다.

### 3.4 예외 투명성 — catch와 onCompletion

Flow의 또 다른 규칙은 **예외 투명성(exception transparency)** 이다. 다운스트림(수집자)에서 던진 예외를 업스트림이 삼키고 계속 `emit`해서는 안 된다. 이 규칙 때문에 `catch` 연산자는 **자기보다 위쪽에서 난 예외만** 잡는다.

```kotlin
flow { emit(1); throw RuntimeException("upstream") }
    .catch { println("catch: ${it.message}"); emit(-1) }   // 대체 값 방출 가능
    .onCompletion { cause -> println("onCompletion cause=$cause") }
    .collect { println("got $it") }

try {
    flowOf(1, 2)
        .catch { println("여기엔 안 옴") }
        .collect { if (it == 2) throw IllegalArgumentException("downstream") }
} catch (e: IllegalArgumentException) {
    println("밖에서 잡힘: ${e.message}")
}
```

```
got 1
catch: upstream
got -1
onCompletion cause=null
밖에서 잡힘: downstream
```

- 업스트림 예외는 `catch`가 잡고 `-1`을 대신 내보냈다. `catch`보다 아래에 있는 `onCompletion`은 예외를 보지 못했으므로 `cause=null`이다.
- `collect` 람다 안의 예외는 `catch`를 지나치고 `collect` 호출부로 그대로 던져진다.
- `onCompletion`은 Flow가 정상 종료, 예외, 취소 중 무엇으로 끝나든 호출되는 `finally` 역할이다. `cause`로 종료 원인을 받는다.

수집자의 예외까지 연산자 체인에서 처리하고 싶다면, 처리 로직을 `onEach`로 옮기고 그 아래에 `catch`를 둔 뒤 인자 없는 `collect()`를 호출한다.

```kotlin
flow
    .onEach { process(it) }          // 처리 로직을 업스트림으로
    .catch { logger.error("처리 실패", it) }
    .collect()
```

<br>

## 4. Flow의 백프레셔

### 4.1 일시 중단이 곧 백프레셔다

Reactive Streams는 구독자가 `request(n)`으로 받을 양을 알려 주는 방식으로 백프레셔를 구현한다. Flow에는 이런 프로토콜이 없다. 3.2의 타임라인처럼 `emit`이 수집자의 처리가 끝날 때까지 **반환되지 않기** 때문이다. 소비자가 느리면 생산자가 자동으로 멈춘다. 별도 설정 없이 일시 중단이 백프레셔 역할을 한다.

대신 생산과 소비가 **순차적**이 된다. 둘을 겹치거나 일부 값을 건너뛰고 싶다면 연산자로 전략을 고른다.

### 4.2 buffer / conflate / collectLatest 비교

100ms마다 값을 내는 생산자와 값마다 300ms가 걸리는 소비자를 네 가지 방식으로 연결해 본다.

```kotlin
fun src() = flow { for (i in 1..3) { delay(100); emit(i) } }

src().collect { delay(300) }                // 기본
src().buffer().collect { delay(300) }       // buffer()
src().conflate().collect { delay(300) }     // conflate()
src().collectLatest { delay(300) }          // collectLatest
```

```
기본           1200ms 처리=[1, 2, 3]
buffer()     1000ms 처리=[1, 2, 3]
conflate()    700ms 처리=[1, 3]
collectLatest  600ms 처리=[3]
```

| 전략 | 동작 | 시간 계산 | 값 손실 |
|------|------|-----------|---------|
| 기본 | 생산과 소비가 순차 실행 | (100 + 300) × 3 = 1200ms | 없음 |
| `buffer()` | 채널을 끼워 생산자와 수집자를 별도 코루틴으로 분리 | 첫 값 100 + 소비 300 × 3 = 1000ms | 없음 (버퍼가 차면 생산자가 멈춤) |
| `conflate()` | 수집자가 바쁜 동안 들어온 값 중 **최신 것만** 남김 | 1 처리(100~400) 중 2, 3 도착 → 2 버림, 3 처리(400~700) | 중간 값 |
| `collectLatest` | 새 값이 오면 **처리 중인 블록을 취소**하고 새 값으로 다시 시작 | 1, 2 처리는 취소되고 3만 완료(300~600) | 처리 중이던 값 |

- `buffer(capacity, onBufferOverflow)`는 2.2의 채널 설정을 그대로 받는다. 기본은 `BUFFERED`, `SUSPEND`다.
- `conflate()`는 `buffer(CONFLATED)`와 같다.
- `collectLatest`는 "이전 처리가 무의미해지는" 경우(검색어 자동완성처럼 최신 요청만 의미 있는 경우)에 맞다. 처리 블록이 **중간에 취소될 수 있다**는 점을 항상 염두에 둬야 한다.

<br>

## 5. Hot Flow — SharedFlow와 StateFlow

cold Flow는 수집자마다 업스트림을 새로 실행한다. 하나의 이벤트 원천을 여러 구독자에게 **공유**해야 한다면 hot Flow가 필요하다. `SharedFlow`와 그 특수형인 `StateFlow`가 그 역할을 한다. 둘 다 **수집이 끝나지 않는다**(`collect`가 정상 종료로 반환되지 않는다).

### 5.1 SharedFlow — replay와 extraBufferCapacity

```kotlin
fun <T> MutableSharedFlow(
    replay: Int = 0,
    extraBufferCapacity: Int = 0,
    onBufferOverflow: BufferOverflow = BufferOverflow.SUSPEND
): MutableSharedFlow<T>
```

| 파라미터 | 의미 |
|----------|------|
| `replay` | 새 구독자에게 다시 보내 줄 최근 값의 개수 (`replayCache`) |
| `extraBufferCapacity` | `replay` 외에 추가로 두는 버퍼. 느린 구독자가 있을 때 `emit`이 바로 멈추지 않게 한다. |
| `onBufferOverflow` | 버퍼가 가득 찼을 때의 동작. `SUSPEND`가 아닌 값은 `replay`나 `extraBufferCapacity`가 1 이상일 때만 허용된다. |

마지막 제약은 실제로 생성자에서 검사한다. `MutableSharedFlow<Int>(onBufferOverflow = BufferOverflow.DROP_OLDEST)`를 호출하면 다음 예외가 난다.

```
IllegalArgumentException: replay or extraBufferCapacity must be positive with non-default onBufferOverflow strategy DROP_OLDEST
```

기본 설정(`replay = 0`)의 동작을 확인해 보자.

```kotlin
val events = MutableSharedFlow<String>()          // replay = 0
events.emit("A")                                  // 구독자 0명
println("tryEmit B = ${events.tryEmit("B")}")
val job = launch { events.collect { println("구독자 수신: $it") } }
yield()
events.emit("C")
yield()
job.cancel()

val replayed = MutableSharedFlow<Int>(replay = 2)
(1..4).forEach { replayed.emit(it) }
println("replayCache = ${replayed.replayCache}")
```

```
tryEmit B = true
구독자 수신: C
replayCache = [3, 4]
```

구독자가 없을 때 보낸 `A`와 `B`는 **아무도 받지 못하고 사라졌다.** `emit`은 멈추지도 않았고 `tryEmit`은 `true`를 돌려줬다. 공식 문서에 따르면 구독자가 없을 때는 최근 `replay`개만 저장되고 버퍼 오버플로 동작은 일어나지 않는다. `replay = 2`인 경우 마지막 두 값 `[3, 4]`만 남는다.

### 5.2 StateFlow — 값을 가진 SharedFlow

`StateFlow`는 **항상 현재 값 하나를 가진** SharedFlow다. 초기값이 필수이고, `value` 프로퍼티로 언제든 읽고 쓸 수 있다. 동작은 다음 설정의 SharedFlow와 비슷하다.

```kotlin
// StateFlow ≈ 이렇게 설정한 SharedFlow + distinctUntilChanged + value
MutableSharedFlow<T>(replay = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)
```

```kotlin
val state = MutableStateFlow(0)
val j = launch { state.collect { println("state 수신: $it") } }
yield()
state.value = 1; state.value = 2; state.value = 2
yield()
state.value = 2
yield()
println("현재 value = ${state.value}")
j.cancel()
```

```
state 수신: 0
state 수신: 2
현재 value = 2
```

- **구독 즉시 현재 값을 받는다.** 구독자는 초기값 `0`부터 받았다.
- **conflation**: 구독자가 값을 처리하기 전에 `1`, `2`가 연달아 들어오자 중간 값 `1`은 건너뛰고 최신 값 `2`만 받았다. StateFlow는 모든 변경 이력을 전달하지 않는다. "지금 상태"만 보장한다.
- **같은 값은 다시 보내지 않는다.** 마지막 `state.value = 2`는 기존 값과 같으므로 구독자에게 전달되지 않았다. 비교는 `equals`로 한다. 따라서 `data class`의 내부 필드를 바꾼 **같은 인스턴스**를 다시 넣으면 변경으로 인식되지 않는다. 상태는 불변 객체로 두고 `copy()`로 새 인스턴스를 만든다.

동시에 여러 코루틴이 상태를 바꾼다면 `state.value = state.value + 1` 대신 원자적으로 갱신하는 `update { it + 1 }`을 쓴다.

### 5.3 stateIn / shareIn — cold Flow를 hot으로

이미 cold Flow가 있다면 `stateIn`이나 `shareIn`으로 hot Flow로 바꿀 수 있다. 업스트림은 지정한 `scope`에서 **한 번만** 실행되고 결과를 여러 구독자가 나눠 받는다.

```kotlin
fun <T> Flow<T>.shareIn(scope: CoroutineScope, started: SharingStarted, replay: Int = 0): SharedFlow<T>
fun <T> Flow<T>.stateIn(scope: CoroutineScope, started: SharingStarted, initialValue: T): StateFlow<T>
```

`started`는 업스트림을 언제 시작하고 멈출지 정한다.

| 전략 | 시작 | 중지 |
|------|------|------|
| `SharingStarted.Eagerly` | 즉시 | `scope`가 취소될 때 |
| `SharingStarted.Lazily` | 첫 구독자가 나타날 때 | `scope`가 취소될 때 |
| `SharingStarted.WhileSubscribed(stopTimeoutMillis = 0, replayExpirationMillis = Long.MAX_VALUE)` | 첫 구독자가 나타날 때 | 마지막 구독자가 사라지고 `stopTimeoutMillis`가 지났을 때 (다시 구독하면 재시작) |

`WhileSubscribed`의 동작을 확인해 보자.

```kotlin
val upstream = flow {
    log("업스트림 시작")
    try { var i = 0; while (true) { emit(i++); delay(100) } }
    finally { log("업스트림 취소됨") }
}
val scope = CoroutineScope(coroutineContext + Job())
val shared = upstream.stateIn(scope, SharingStarted.WhileSubscribed(stopTimeoutMillis = 300), -1)
log("stateIn 직후 value=${shared.value}")
delay(200)
launch { shared.take(3).collect { log("구독 $it") } }.join()
log("구독자 0명, value=${shared.value}")
delay(500)
log("value=${shared.value}")
scope.cancel()
```

```
[0ms] stateIn 직후 value=-1
[200ms] 구독 -1
[200ms] 업스트림 시작
[200ms] 구독 0
[300ms] 구독 1
[300ms] 구독자 0명, value=1
[600ms] 업스트림 취소됨
[800ms] value=3
```

- 구독자가 생기기 전에는 업스트림이 시작되지 않고 `value`는 초기값 `-1`이다.
- 첫 구독자는 현재 값 `-1`을 먼저 받고, 그다음 업스트림이 시작된다.
- 구독자가 300ms에 사라졌지만 업스트림은 `stopTimeoutMillis = 300`만큼 더 돌아 600ms에 취소됐다. 그 사이 값이 3까지 올라갔다.
- `replayExpirationMillis`가 기본값(`Long.MAX_VALUE`)이므로 업스트림이 멈춘 뒤에도 마지막 값 `3`이 남아 있다.

`stopTimeoutMillis`는 구독자가 잠깐 끊겼다가 곧 다시 붙는 상황(예: 재연결)에서 업스트림을 불필요하게 재시작하지 않게 해 준다.

<br>

## 6. 선택 기준표

| | `Channel` | `Flow` (cold) | `SharedFlow` | `StateFlow` |
|---|---|---|---|---|
| 성격 | hot | cold | hot | hot |
| 값 하나를 받는 수신자 수 | **한 명** (경쟁 수신) | 수집자마다 독립 실행 | **모든** 구독자 | **모든** 구독자 |
| 구독 전에 보낸 값 | 버퍼에 남아 있으면 받음 | 해당 없음 (수집 시 생산) | `replay`만큼만 받음 | 현재 값 1개 받음 |
| 끝(완료) | `close()`로 끝남 | 블록이 끝나면 완료 | 완료되지 않음 | 완료되지 않음 |
| 중간 값 손실 | 설정에 따라 (`DROP_*`, `CONFLATED`) | 없음 (기본) | 설정에 따라 | 항상 최신 값으로 conflate |
| 대표 용도 | 작업 큐, 워커 분배, 코루틴 간 핸드오프 | DB 조회 결과 스트리밍, 변환 파이프라인 | 이벤트 브로드캐스트 | 현재 상태 공유, 설정값, 진행률 |

판단 순서로 정리하면 다음과 같다.

1. 값 하나를 **한 소비자만** 처리해야 한다 → `Channel`
2. 수집할 때 데이터를 만들고, 수집자마다 독립적으로 처리해도 된다 → `Flow`
3. 여러 구독자가 **같은 이벤트를 모두** 받아야 한다 → `SharedFlow`
4. 이벤트가 아니라 **현재 상태**가 중요하다 → `StateFlow`

<br>

## 7. 연산자 내부 — 무엇이 채널을 만드는가

3.1에서 본 것처럼 `map`, `filter`, `onEach`, `take` 같은 대부분의 연산자는 수집자 코루틴 안에서 도는 함수 호출이다. 코루틴이나 채널을 새로 만들지 않는다.

반대로 다음 연산자는 **업스트림을 별도 코루틴에서 실행하고 채널로 연결한다.**

| 연산자 | 이유 |
|--------|------|
| `buffer`, `conflate` | 생산과 소비를 분리하기 위해 |
| `flowOn` | 업스트림을 다른 디스패처에서 실행하기 위해 (디스패처가 실제로 바뀔 때만) |
| `collectLatest`, `mapLatest`, `flatMapLatest` | 새 값이 오면 이전 처리를 취소하기 위해 |
| `flatMapMerge`, `merge` | 여러 Flow를 동시에 수집하기 위해 |
| `channelFlow`, `callbackFlow` | 블록 안에서 여러 코루틴이 값을 보내기 위해 |

`flow { }` 블록 안에서 `launch`를 띄워 그 안에서 `emit`하면 3.3의 컨텍스트 보존 규칙에 걸린다. 여러 코루틴에서 값을 보내야 한다면 `channelFlow { }`를 쓰고 `send`로 보낸다. 콜백 기반 API를 Flow로 감쌀 때는 `callbackFlow { }` 안에서 `trySend`로 보내고, 마지막에 `awaitClose { 리스너_해제() }`를 호출한다.

`buffer`와 `flowOn`이 연달아 있으면 채널 하나로 합쳐지는 퓨전(fusion) 최적화가 적용된다. 예를 들어 `flowOn(Dispatchers.IO).buffer(10)`은 채널을 두 개 만들지 않는다.

<br>

## 8. 백엔드에서 쓰는 방식

> 이 장의 코드는 구조를 보여 주기 위한 예시이며 실행하지 않았다.

### 8.1 Spring 컨트롤러에서 Flow 반환

Spring Framework 공식 문서의 Coroutines 항목은 Spring MVC와 WebFlux의 `@Controller`에서 `suspend` 함수와 `Flow` 반환값을 지원한다고 명시한다. Reactor 타입과의 대응은 `Mono<T>` → `suspend fun ...: T`, `Flux<T>` → `Flow<T>`다.

```kotlin
@RestController
class OrderController(private val orderRepository: OrderRepository) {

    @GetMapping("/orders/{id}")
    suspend fun findOne(@PathVariable id: Long): Order? =
        orderRepository.findById(id)

    @GetMapping("/orders", produces = [MediaType.TEXT_EVENT_STREAM_VALUE])
    fun stream(): Flow<Order> = orderRepository.findAll()
}

// Spring Data의 코루틴 리포지토리 (R2DBC 등 리액티브 드라이버 필요)
interface OrderRepository : CoroutineCrudRepository<Order, Long>
```

두 스택의 차이는 알아 둬야 한다. Spring 문서에 따르면 Spring MVC는 리액티브 타입을 스트리밍할 때 응답 쓰기 자체는 **블로킹**이며 별도 스레드에서 수행된다. 끝까지 논블로킹으로 흘려보내려면 WebFlux와 리액티브 드라이버(R2DBC 등) 조합이 필요하다.

### 8.2 JDBC 결과를 Flow로 흘려보내기

블로킹 JDBC를 써야 한다면 `flowOn(Dispatchers.IO)`로 블로킹 구간을 IO 디스패처로 보낸다. 이렇게 하면 Flow 쪽에서는 행을 쌓지 않는다. 하지만 **드라이버가 결과 전체를 미리 메모리로 읽어 오는지는 별개 문제다.** 주요 드라이버는 기본 설정에서 결과 전체를 읽어 온다.

- **PostgreSQL JDBC**: `autocommit = false`이고 `fetchSize > 0`일 때만 커서로 나눠 읽는다. 그 외에는 결과 전체를 한 번에 가져온다.
- **MySQL Connector/J**: 기본은 결과 전체 버퍼링이다. 나눠 읽으려면 `useCursorFetch=true` 같은 설정이 필요하다.

Spring 트랜잭션은 스레드에 묶이므로, `flowOn(Dispatchers.IO)`가 실행하는 IO 스레드에는 `@Transactional` 트랜잭션이 없다. 그 위에서 `JdbcTemplate`을 호출하면 커넥션은 autocommit 상태가 된다. 그래서 아래 예제는 커넥션을 직접 잡아 트랜잭션 경계와 `fetchSize`를 Flow 블록 안에서 정한다.

```kotlin
fun streamOrders(dataSource: DataSource): Flow<Order> = flow {
    dataSource.connection.use { conn ->
        conn.autoCommit = false                    // PostgreSQL 커서 조회의 전제 조건
        conn.prepareStatement("SELECT id, amount FROM orders").use { ps ->
            ps.fetchSize = 500                     // 한 번에 가져올 행 수
            ps.executeQuery().use { rs ->
                while (rs.next()) {
                    emit(Order(rs.getLong("id"), rs.getBigDecimal("amount")))
                }
            }
        }
        conn.commit()
    }
}.flowOn(Dispatchers.IO)
```

- `use`로 커넥션, 문장, `ResultSet`을 모두 닫는다. 수집이 중간에 취소돼도 `use`의 `finally`에서 닫힌다.
- `flowOn`이 채널을 끼워 넣으므로 DB 읽기와 하위 처리가 동시에 진행된다. 하위 처리가 느리면 버퍼가 찬 뒤 `emit`이 멈추고, 그동안 커서도 더 읽지 않는다.
- 그 대가로 **수집이 끝날 때까지 커넥션 하나와 트랜잭션 하나를 점유한다.** 하위 처리가 느리면 커넥션 풀이 고갈되고 트랜잭션이 길어질 수 있다.
- MySQL이라면 JDBC URL에 `useCursorFetch=true`를 추가해야 `fetchSize`가 적용된다. 세부 동작은 드라이버 문서를 확인한다.

### 8.3 Channel로 작업 큐 만들기

같은 JVM 안에서 요청 처리와 무거운 후처리를 분리할 때는 2.4의 fan-out 패턴을 그대로 쓸 수 있다. `Channel(capacity = 1000)`처럼 용량을 정해 두면 큐가 가득 찼을 때 `send`가 멈추므로 무제한으로 쌓이지 않는다. 다만 채널은 **메모리 안의** 큐라서 프로세스가 죽으면 내용이 사라진다. 유실되면 안 되는 작업이라면 Kafka 같은 외부 메시지 브로커가 맞다.

<br>

## 9. 흔한 함정

### 9.1 StateFlow/SharedFlow의 collect는 끝나지 않는다

```kotlin
suspend fun printState() {
    state.collect { println(it) }
    println("여기는 실행되지 않는다")
}
```

hot Flow의 `collect`는 수집 코루틴이 취소될 때까지 반환되지 않는다. 그 뒤 코드는 실행되지 않는다. 필요한 만큼만 받으려면 `first()`, `take(n)`, `first { 조건 }`을 쓰거나 별도 `launch`에서 수집한다.

### 9.2 replay = 0인 SharedFlow는 구독 전 값을 잃는다

5.1처럼 구독자가 붙기 전에 보낸 이벤트는 사라진다. 특히 `launch { flow.collect { } }`로 구독을 시작하고 **바로** `emit`하면, 수집 코루틴이 아직 실행되지 않아 첫 이벤트를 놓칠 수 있다. 대응 방법은 세 가지다.

- 놓치면 안 되는 이벤트라면 `replay`를 1 이상으로 둔다. 단, 나중에 구독한 쪽이 지난 이벤트를 다시 받는다는 점을 감수해야 한다.
- 한 소비자가 모든 이벤트를 받아야 한다면 SharedFlow가 아니라 `Channel`을 쓴다. 채널은 수신자가 없어도 버퍼에 값을 보관한다.
- 구독이 실제로 시작된 뒤 보내야 한다면 `onSubscription { }` 연산자나 `subscriptionCount`로 구독 시점을 확인한다.

### 9.3 flow 안의 블로킹 호출

```kotlin
// 나쁜 예: 수집자의 스레드를 블로킹
flow { emit(jdbcTemplate.queryForList(sql)) }

// 좋은 예: 블로킹 구간을 IO 디스패처로
flow { emit(jdbcTemplate.queryForList(sql)) }.flowOn(Dispatchers.IO)
```

`flow { }` 블록은 수집자의 컨텍스트에서 실행된다. 수집자가 `Dispatchers.Default`나 이벤트 루프 스레드(WebFlux의 Netty 등)에서 돌고 있다면, 블록 안의 블로킹 호출이 그 스레드를 점유해 다른 코루틴까지 멈춘다. `withContext`로 감싸고 `emit`하는 방식은 3.3의 컨텍스트 보존 규칙에 걸리므로 `flowOn`을 쓴다.

### 9.4 GlobalScope에서 수집하거나 공유하기

```kotlin
// 나쁜 예
GlobalScope.launch { events.collect { handle(it) } }
val prices = priceFlow.shareIn(GlobalScope, SharingStarted.Eagerly)
```

`GlobalScope`에서 시작한 코루틴은 어떤 부모에도 묶이지 않는다. 애플리케이션 컴포넌트가 종료돼도 수집이 계속되고, `shareIn`/`stateIn`의 업스트림은 영원히 돈다. 컴포넌트 생명주기에 맞춘 스코프를 만들고 종료 시 취소한다.

```kotlin
@Component
class PriceTicker(priceFlow: Flow<Price>) : DisposableBean {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val prices: StateFlow<Price?> =
        priceFlow.stateIn(scope, SharingStarted.WhileSubscribed(5_000), null)

    override fun destroy() = scope.cancel()
}
```

### 9.5 CancellationException을 삼키는 catch

`collectLatest`나 `WhileSubscribed`처럼 취소를 적극적으로 쓰는 연산자 아래에서 `try { } catch (e: Exception) { }`로 모든 예외를 잡으면 취소 신호까지 삼킨다. 취소 예외는 다시 던져야 한다는 원칙은 [Kotlin Coroutines 실전 가이드](/2026/04/01/kotlin-coroutines-guide/)의 예외 처리 패턴과 같다.

<br>

## 정리

| 개념 | 핵심 |
|------|------|
| `Channel` | hot. 코루틴 간 통신 통로. 값 하나는 수신자 한 명이 받는다. 닫을 책임자를 정해야 한다. |
| 채널 용량 | `RENDEZVOUS`(기본, 0) / `BUFFERED`(JVM 기본 64) / `UNLIMITED` / `CONFLATED`, 그리고 `onBufferOverflow` |
| `Flow` | cold. 수집할 때마다 처음부터 실행. `emit`은 수집자를 직접 호출한다. |
| 컨텍스트 보존 | `emit`은 수집자 컨텍스트에서만. 업스트림 컨텍스트 변경은 `flowOn` |
| 예외 투명성 | `catch`는 업스트림 예외만 잡는다. `onCompletion`은 `finally` |
| 백프레셔 | 기본은 일시 중단. `buffer`(분리), `conflate`(최신 값), `collectLatest`(이전 처리 취소) |
| `SharedFlow` | hot 브로드캐스트. `replay`, `extraBufferCapacity`. 구독 전 값은 `replay`만큼만 남는다. |
| `StateFlow` | 현재 값 하나. conflation과 `equals` 기반 중복 제거 |
| `stateIn` / `shareIn` | cold → hot. `Eagerly` / `Lazily` / `WhileSubscribed` |

Channel은 "누가 받는가"를, Flow는 "언제 실행되는가"를 기준으로 이해하면 된다. Channel은 값을 한 소비자에게 **넘겨주는** 도구이고, Flow는 값을 만드는 과정을 **선언**해 두는 도구다. SharedFlow와 StateFlow는 그 선언을 여러 구독자가 공유하도록 hot으로 바꾼 형태다.

<br>

관련 포스트
----------

- [Kotlin Coroutines 실전 가이드](/2026/04/01/kotlin-coroutines-guide/)
- [Kotlin 고급 문법](/2026/04/01/kotlin-advanced-syntax/)

References
----------

- [Asynchronous Flow — Kotlin Documentation](https://kotlinlang.org/docs/flow.html)
- [Channels — Kotlin Documentation](https://kotlinlang.org/docs/channels.html)
- [Channel — kotlinx.coroutines API](https://kotlinlang.org/api/kotlinx.coroutines/kotlinx-coroutines-core/kotlinx.coroutines.channels/-channel/)
- [MutableSharedFlow — kotlinx.coroutines API](https://kotlinlang.org/api/kotlinx.coroutines/kotlinx-coroutines-core/kotlinx.coroutines.flow/-mutable-shared-flow.html)
- [SharedFlow — kotlinx.coroutines API](https://kotlinlang.org/api/kotlinx.coroutines/kotlinx-coroutines-core/kotlinx.coroutines.flow/-shared-flow/)
- [StateFlow — kotlinx.coroutines API](https://kotlinlang.org/api/kotlinx.coroutines/kotlinx-coroutines-core/kotlinx.coroutines.flow/-state-flow/)
- [SharingStarted — kotlinx.coroutines API](https://kotlinlang.org/api/kotlinx.coroutines/kotlinx-coroutines-core/kotlinx.coroutines.flow/-sharing-started/)
- [Issuing a Query and Processing the Result (cursor-based fetch) — PostgreSQL JDBC](https://jdbc.postgresql.org/documentation/query/#getting-results-based-on-a-cursor)
- [Coroutines — Spring Framework Reference](https://docs.spring.io/spring-framework/reference/languages/kotlin/coroutines.html)
- [kotlinx.coroutines — GitHub](https://github.com/Kotlin/kotlinx.coroutines)
