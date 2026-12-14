---
title: "Rust async/await와 Tokio: Future, 런타임, 그리고 취소"
subtitle: "poll과 Waker, 상태 기계, tokio::spawn의 Send + 'static, join!/select!, 채널, spawn_blocking, Pin, Kotlin 코루틴과 비교"
layout: post
date: "2026-12-07"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, async, await, tokio, future, poll, waker, pin, select, join, joinset, spawn_blocking, mpsc, oneshot, broadcast, kotlin coroutines"
description: "Java/Kotlin 개발자를 위한 Rust async/await와 Tokio 정리. 스레드와 태스크의 차이, Future 트레이트와 poll·Waker, 게으른 future, async fn이 상태 기계로 바뀌는 방식, Tokio 런타임과 tokio::spawn의 Send + 'static 제약, JoinSet, join!과 select!, drop으로 일어나는 취소, 타임아웃, Mutex 선택, mpsc·oneshot·broadcast 채널, spawn_blocking, Pin, Kotlin 코루틴과의 비교와 흔한 함정을 실행한 예제로 설명합니다."
series: "Rust 마스터"
series_order: 5
tags:
  - Rust
  - Async
  - Tokio
  - Concurrency
  - Kotlin
categories:
  - rust
---

## 들어가며

Kotlin 백엔드 개발자에게 비동기는 대개 코루틴이다. `suspend fun`을 쓰고, `coroutineScope` 안에서 `async`로 병렬 호출을 띄우고, 블로킹 JDBC 호출은 `Dispatchers.IO`로 보낸다.

Rust에도 `async`/`await`가 있고 겉모양은 비슷하지만 속은 꽤 다르다. 표준 라이브러리에는 `Future` 트레이트와 문법만 있고 그것을 실행할 런타임이 없다. future는 누군가 poll하기 전까지 한 줄도 실행되지 않는다. 취소는 예외가 아니라 **future를 drop하는 것**이다. 그리고 `.await`를 넘어 사는 값까지 `Send` 검사 대상이 된다.

스레드, `Send`/`Sync`, `Arc<Mutex<T>>`, 표준 `mpsc` 채널은 [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/)에서 다뤘으므로 다시 설명하지 않는다. 코루틴 쪽은 [Kotlin Coroutines 실전 가이드](/2026/04/01/kotlin-coroutines-guide/)와 [Kotlin Flow와 Channel](/2026/12/07/kotlin-flow-channel/)을 참고하면 된다.

**실행 환경:** `rustc 1.98.1`, edition 2024, `clippy 0.1.98`. 외부 크레이트는 `tokio 1.54.1`(`=1.54.1`로 고정, features: `full`) 하나다. 모든 예제는 Cargo 프로젝트에서 `cargo run`으로 실행했고 `cargo clippy -- -D warnings`를 통과했다. 에러 예제는 같은 버전으로 `cargo build`한 출력이며, 긴 출력은 핵심 줄만 남기고 `(중략)`으로 표시했다. 로컬 경로는 가렸다. 경과 시간, 스레드 수, 출력 순서도 실행할 때마다, 기계마다 달라진다.

---

## 1. 왜 async인가: 스레드 대신 태스크

OS 스레드는 각자 스택을 갖고, 블로킹 I/O를 하면 응답이 올 때까지 아무것도 못 한다. 동시 연결 1만 개를 스레드 1만 개로 받으면 메모리와 컨텍스트 스위칭 비용을 감당해야 한다. Java가 NIO와 가상 스레드로, Kotlin이 코루틴으로 간 이유와 같다.

Rust의 답은 런타임이 적은 수의 OS 스레드 위에서 번갈아 실행하는 가벼운 **태스크**다. I/O를 기다리는 태스크는 스레드를 놓아준다.

```rust
use std::time::{Duration, Instant};

#[tokio::main]
async fn main() {
    let start = Instant::now();
    let mut handles = Vec::with_capacity(10_000);
    for i in 0..10_000u64 {
        handles.push(tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await; // I/O 대기 흉내
            i
        }));
    }
    let mut sum = 0;
    for h in handles {
        sum += h.await.unwrap();
    }
    println!("tasks = 10000, sum = {sum}, elapsed = {:?}", start.elapsed());
}
```

```text
tasks = 10000, sum = 49995000, elapsed = 114.628542ms
```

100ms씩 기다리는 태스크 1만 개가 약 0.1초에 끝났다(debug 빌드). `tokio::time::sleep`은 스레드를 재우지 않고, 타이머를 걸어 둔 뒤 "지금은 진행할 수 없다"고 런타임에 알리고 스레드를 돌려준다.

---

## 2. Future 트레이트: poll, Poll, Waker

Rust의 비동기 값은 모두 `std::future::Future`를 구현한다.

```rust
pub trait Future {
    type Output;
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output>;
}

pub enum Poll<T> { Ready(T), Pending }
```

- **`poll`**: "진행할 수 있는 만큼 진행해 봐라"는 요청이다. 끝났으면 `Ready(값)`, 아직이면 `Pending`.
- **`Waker`**: `Pending`을 돌려줄 때 future는 `cx.waker()`를 맡겨 둔다. 소켓에 데이터가 오거나 타이머가 만료되면 그 `Waker`의 `wake()`가 불리고, 런타임은 그 태스크를 다시 poll한다.

런타임은 `Pending`인 태스크를 내려놓고 `wake`가 올 때만 다시 poll한다. 1절에서 1만 개 태스크가 스레드 몇 개로 돌아간 원리다. 직접 구현해 보면 이렇다.

```rust
use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll};

/// n번 Pending을 돌려준 뒤 Ready가 되는 future
struct CountDown {
    remaining: u32,
    polls: u32,
}

impl Future for CountDown {
    type Output = u32;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<u32> {
        self.polls += 1;
        if self.remaining == 0 {
            println!("  poll #{} -> Ready", self.polls);
            Poll::Ready(self.polls)
        } else {
            println!("  poll #{} -> Pending (remaining = {})", self.polls, self.remaining);
            self.remaining -= 1;
            // 다시 poll해 달라고 executor에 알린다. 이걸 빼면 영원히 깨어나지 않는다.
            cx.waker().wake_by_ref();
            Poll::Pending
        }
    }
}

#[tokio::main]
async fn main() {
    let polls = CountDown { remaining: 2, polls: 0 }.await;
    println!("총 poll 횟수 = {polls}");
}
```

실행하면 `poll #1 -> Pending (remaining = 2)`, `poll #2 -> Pending (remaining = 1)`, `poll #3 -> Ready`, `총 poll 횟수 = 3`이 차례로 출력된다. `.await`는 "`Ready`가 될 때까지 poll하고, `Pending`이면 나도 `Pending`을 돌려준다"는 뜻이다. 실제 I/O future는 `Waker`를 OS 이벤트(kqueue, epoll 등)를 감시하는 쪽에 등록한다. `wake`를 부르지 않고 `Pending`만 돌려주면 그 태스크는 에러 없이 영원히 멈춰 있다.

### 2.1 future는 게으르다

`async fn`을 호출하면 본문이 실행되는 것이 아니라 **future 값이 만들어질 뿐**이다.

```rust
async fn load_user(id: u64) -> String {
    println!("  load_user({id}) 실행 시작");
    format!("user-{id}")
}

#[tokio::main]
async fn main() {
    println!("1. future 생성 전");
    let fut = load_user(7); // 아직 아무것도 실행되지 않는다
    println!("2. future 생성 후, await 전");
    let user = fut.await; // 여기서 처음 poll된다
    println!("3. await 결과: {user}");

    let _never = load_user(8); // await하지 않은 future는 그냥 drop된다
    println!("4. 끝");
}
```

출력은 `1. future 생성 전` → `2. future 생성 후, await 전` → `load_user(7) 실행 시작` → `3. await 결과: user-7` → `4. 끝` 순서였다. `load_user(7)`은 `.await`에서야 실행됐고, `load_user(8)`은 끝까지 실행되지 않았다. Kotlin의 `suspend fun`은 호출하면 그 자리에서 실행되고, `async { }`도 기본값(`CoroutineStart.DEFAULT`)이면 곧바로 실행이 예약되어 await하지 않아도 진행된다. Rust의 future는 `.await`나 `tokio::spawn`처럼 **누군가 poll을 시작해야** 움직인다.

---

## 3. async fn은 상태 기계가 된다

컴파일러는 `async fn`을 `Future`를 구현하는 익명 타입으로 바꾼다. 개념적으로는 각 `.await` 지점을 상태로 갖는 enum이고, `poll`이 불릴 때마다 다음 `.await`까지 진행한 뒤 상태를 저장하고 돌아온다. 그래서 **`.await`를 넘어 살아 있는 지역 변수는 future 값 안에 저장된다.** 스레드라면 스택에 있었을 값이다. `size_of_val`로 확인할 수 있다.

```rust
use std::time::Duration;

async fn tick() {
    tokio::time::sleep(Duration::from_millis(1)).await;
}

async fn small() -> u8 {
    let x = 1u8;
    tick().await;
    x
}

async fn holds_buffer() -> u8 {
    let buf = [0u8; 4096]; // .await를 넘어 살아 있는 지역 변수
    tick().await;
    buf[0]
}

async fn drops_buffer_before_await() -> u8 {
    let first = {
        let buf = [0u8; 4096];
        buf[0]
    }; // buf는 .await 전에 끝난다
    tick().await;
    first
}

fn main() {
    println!("small                     = {} bytes", size_of_val(&small()));
    println!("holds_buffer              = {} bytes", size_of_val(&holds_buffer()));
    println!("drops_buffer_before_await = {} bytes", size_of_val(&drops_buffer_before_await()));
}
```

```text
small                     = 128 bytes
holds_buffer              = 4224 bytes
drops_buffer_before_await = 128 bytes
```

`.await`를 넘어 4KB 배열을 들고 있는 future만 커졌다(debug·release 같은 값. 정확한 바이트 수는 컴파일러 구현 세부다). 무엇이 `.await`를 넘어 살아 있는지가 future의 크기와, 5절에서 볼 **future가 `Send`인지**를 결정한다.

---

## 4. 런타임: Rust에는 내장 executor가 없다

future를 poll하고, `Waker`로 다시 스케줄하고, 소켓·타이머 이벤트를 OS에서 받아 오는 것이 **런타임**이다. 표준 라이브러리에는 없다. 문법은 언어에, 실행기는 라이브러리에 있는 구조이고, 백엔드에서 가장 널리 쓰이는 것이 Tokio다.

`#[tokio::main]`은 매크로다. Tokio 문서에 따르면 `#[tokio::main] async fn main()`은 평범한 동기 `main`에서 `tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap().block_on(async { ... })`를 호출하는 코드와 같다. `enable_all()`은 I/O 드라이버와 타이머를 켠다.

런타임은 두 가지다.

- **multi_thread**(기본값): 워커 스레드 여러 개(기본값은 CPU 코어 수)가 태스크를 나눠 실행하고, 한가한 워커가 바쁜 워커의 큐에서 태스크를 가져온다(work stealing).
- **current_thread**: `block_on`을 호출한 스레드 하나에서 모든 태스크를 실행한다. `#[tokio::main(flavor = "current_thread")]`로 고르며, `#[tokio::test]`의 기본값이다.

태스크 8개를 띄워 각 태스크가 실행된 OS 스레드 id를 모아 보면, current_thread는 항상 1개, `worker_threads(4)`인 multi_thread는 실행마다 다른 수(이번 실행에서는 2개)가 나왔다. 중요한 것은 multi_thread에서는 **한 태스크가 `.await`에서 멈췄다가 다른 스레드에서 이어서 실행될 수 있다**는 점이다. 여기서 다음 절의 `Send` 제약이 생긴다.

---

## 5. tokio::spawn과 Send + 'static

`tokio::spawn`은 future를 독립된 태스크로 런타임에 넘긴다. tokio 1.54.1 소스의 바운드는 `F: Future + Send + 'static`, `F::Output: Send + 'static`이고, [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#6-send와-sync-컴파일러가-아는-스레드-안전성)에서 다룬 `thread::spawn`과 같은 모양이다.

- **`'static`**: 태스크는 `spawn`을 부른 함수보다 오래 살 수 있으므로 지역 변수를 빌려 갈 수 없다. 빌리면 E0373 "async block may outlive the current function, but it borrows `orders`"가 나고, 컴파일러가 `async move`를 제안한다. 해법은 `move` 클로저와 같다.
- **`Send`**: 태스크가 `.await`마다 다른 스레드로 옮겨질 수 있으므로, **`.await`를 넘어 살아 있는 모든 값**이 `Send`여야 한다.

### 5.1 .await를 넘어 Rc를 들고 있으면

```rust
use std::rc::Rc;
use std::time::Duration;

#[tokio::main]
async fn main() {
    let handle = tokio::spawn(async {
        let config = Rc::new(String::from("pool=16"));
        tokio::time::sleep(Duration::from_millis(10)).await;
        println!("{config}");
    });
    handle.await.unwrap();
}
```

```text
error: future cannot be sent between threads safely
   --> src/bin/e1_rc.rs:6:18
(중략)
    | |______^ future created by async block is not `Send`
    |
    = help: within `{async block@src/bin/e1_rc.rs:6:31: 6:36}`, the trait `Send` is not implemented for `Rc<String>`
note: future is not `Send` as this value is used across an await
   --> src/bin/e1_rc.rs:8:55
    |
  7 |         let config = Rc::new(String::from("pool=16"));
    |             ------ has type `Rc<String>` which is not `Send`
  8 |         tokio::time::sleep(Duration::from_millis(10)).await;
    |                                                       ^^^^^ await occurs here, with `config` maybe used later
note: required by a bound in `tokio::spawn`
(중략)
176 |         F: Future + Send + 'static,
    |                     ^^^^ required by this bound in `spawn`
```

`Rc`는 태스크 **안에서** 만들었고 스레드 경계를 넘긴 적이 없는데도 에러가 난다. note가 이유를 말한다. `config`가 `.await`를 넘어 살아 있으므로 3절의 상태 기계에 저장되고, 그 future는 `.await` 뒤에 다른 워커에서 이어 실행될 수 있다. `.await` 전에 `Rc`를 다 쓰고 버리면 컴파일되고, 계속 들고 있어야 하면 `Arc`를 쓴다.

### 5.2 .await를 넘어 std MutexGuard를 들고 있으면

백엔드 코드에서 더 자주 만나는 형태다.

```rust
use std::sync::{Arc, Mutex};
use std::time::Duration;

async fn incr(hits: Arc<Mutex<u64>>) {
    let mut n = hits.lock().unwrap();
    tokio::time::sleep(Duration::from_millis(1)).await;
    *n += 1;
}

#[tokio::main]
async fn main() {
    let hits = Arc::new(Mutex::new(0));
    tokio::spawn(incr(hits)).await.unwrap();
}
```

```text
error: future cannot be sent between threads safely
   --> src/bin/e2_guard.rs:13:18
    |
 13 |     tokio::spawn(incr(hits)).await.unwrap();
    |                  ^^^^^^^^^^ future returned by `incr` is not `Send`
    |
    = help: within `impl Future<Output = ()>`, the trait `Send` is not implemented for `std::sync::MutexGuard<'_, u64>`
note: future is not `Send` as this value is used across an await
(중략)
  5 |     let mut n = hits.lock().unwrap();
    |         ----- has type `std::sync::MutexGuard<'_, u64>` which is not `Send`
  6 |     tokio::time::sleep(Duration::from_millis(1)).await;
    |                                                  ^^^^^ await occurs here, with `mut n` maybe used later
```

`std::sync::MutexGuard`는 `Send`가 아니다. 잠금은 잠근 스레드에서 풀어야 하는데, `.await` 뒤 다른 스레드에서 guard가 drop되면 그 전제가 깨진다. 이 에러가 진짜로 알려 주는 것은 **잠금을 쥔 채 `.await` 하는 설계 자체**가 위험하다는 점이다. 고치는 방법은 8절에서 다룬다.

---

## 6. JoinHandle과 JoinSet, 그리고 분리되는 태스크

`JoinHandle<T>`를 `.await`하면 `Result<T, JoinError>`가 나온다. 태스크가 panic하면 프로세스가 죽지 않고 `JoinError`(`is_panic() == true`)로 돌아온다. `JoinSet`은 Java의 `ExecutorCompletionService`처럼 먼저 끝난 태스크부터 `join_next().await`로 꺼낸다.

Kotlin 개발자가 가장 헷갈리기 쉬운 부분은 이것이다. **`tokio::spawn`한 태스크는 부모가 없다.** `JoinHandle`을 drop해도 취소되지 않고 분리(detach)되어 계속 돈다. 취소하려면 `abort()`를 부르거나, `JoinSet`에 담아 두고 그 `JoinSet`을 drop한다.

```rust
use std::time::Duration;
use tokio::task::JoinSet;
use tokio::time::sleep;

struct Guard(&'static str);
impl Drop for Guard {
    fn drop(&mut self) {
        println!("  drop: {}", self.0);
    }
}

async fn work(name: &'static str) {
    let _g = Guard(name);
    sleep(Duration::from_millis(20)).await;
    println!("  완료: {name}");
}

#[tokio::main]
async fn main() {
    println!("1) JoinHandle을 drop:");
    drop(tokio::spawn(work("detached"))); // 태스크는 계속 돈다
    sleep(Duration::from_millis(50)).await;

    println!("2) abort():");
    let h = tokio::spawn(work("aborted"));
    sleep(Duration::from_millis(5)).await;
    h.abort();
    println!("  is_cancelled = {}", h.await.unwrap_err().is_cancelled());

    println!("3) JoinSet을 drop:");
    let mut set = JoinSet::new();
    set.spawn(work("set-a"));
    set.spawn(work("set-b"));
    sleep(Duration::from_millis(5)).await;
    drop(set); // 남은 태스크를 모두 abort
    sleep(Duration::from_millis(50)).await;
    println!("끝");
}
```

```text
1) JoinHandle을 drop:
  완료: detached
  drop: detached
2) abort():
  drop: aborted
  is_cancelled = true
3) JoinSet을 drop:
  drop: set-a
  drop: set-b
끝
```

취소된 태스크는 "완료"를 출력하지 못하고 drop만 됐다. 마지막으로 멈춘 `.await` 지점에서 더 이상 poll되지 않고 버려지며, 지역 변수의 `Drop`은 실행되므로 잠금이나 연결은 정리된다.

`tokio::spawn`은 Kotlin으로 치면 `coroutineScope` 안의 `launch`보다 `GlobalScope.launch`에 가깝다. `JoinSet`으로 범위를 묶을 수 있지만, Kotlin의 Job 계층처럼 자식 실패를 형제에게 자동 전파하지는 않는다. `join_next()`에서 `Err`를 받은 뒤 `abort_all()`할지는 코드로 정한다.

---

## 7. join!과 select!: 취소는 drop이다

한 태스크 안에서 여러 future를 동시에 진행시킬 수도 있다. 같은 태스크 안에서 번갈아 poll될 뿐이므로 `Send + 'static`이 필요 없다.

- **`tokio::join!`**: 모두 끝날 때까지 기다려 결과를 튜플로 돌려준다.
- **`tokio::select!`**: **하나가 먼저 끝나면** 그 분기를 실행하고 **나머지 future는 drop한다**.

6절의 `Guard`를 그대로 쓴다(`use` 문 생략).

```rust
async fn query(name: &'static str, ms: u64) -> &'static str {
    let _g = Guard(name);
    sleep(Duration::from_millis(ms)).await;
    println!("  완료: {name}");
    name
}

#[tokio::main]
async fn main() {
    let start = Instant::now();
    println!("join!:");
    let (a, b) = tokio::join!(query("primary", 50), query("replica", 20));
    println!("  결과 = ({a}, {b}), {}ms", start.elapsed().as_millis());

    let start = Instant::now();
    println!("select!:");
    let winner = tokio::select! {
        v = query("primary", 50) => v,
        v = query("replica", 20) => v,
    };
    println!("  승자 = {winner}, {}ms", start.elapsed().as_millis());
}
```

```text
join!:
  완료: replica
  drop: replica
  완료: primary
  drop: primary
  결과 = (primary, replica), 52ms
select!:
  완료: replica
  drop: replica
  drop: primary
  승자 = replica, 21ms
```

`select!`에서 `primary`는 "완료" 없이 drop됐다. 이것이 Rust async의 **취소**다. 취소 신호도 예외도 없고, 더 이상 poll하지 않고 future를 버리는 것이 전부다.

실무 주의점은 **`.await` 지점마다 future가 사라질 수 있다**는 것이다. "큐에서 꺼냄 → `.await`로 DB 저장 → ack" 순서의 future가 `select!`에서 지면 메시지가 저장도 ack도 없이 사라질 수 있다. Tokio 문서는 메서드마다 이를 "cancel safety" 항목으로 적어 둔다. 또 `select!`는 분기를 확인하는 순서를 기본적으로 무작위로 정하며, 고정하려면 맨 앞에 `biased;`를 쓴다.

**타임아웃**은 작업과 타이머를 `select!`하는 것의 정형화된 버전이다. `tokio::time::timeout(dur, fut).await`는 `Result<T, Elapsed>`를 돌려주고, 시간이 다 되면 안쪽 future를 drop한다. 30ms 작업에 100ms를 주면 `Ok("OK")`, 500ms 작업이면 `Err`이고 `Display`는 `deadline has elapsed`였다. Kotlin의 `withTimeout`이 예외를 던지는 것과 달리 평범한 `Err` 값이라 `?`로 다른 에러와 똑같이 다룰 수 있다.

---

## 8. tokio::sync::Mutex와 std::sync::Mutex

async 코드라고 항상 `tokio::sync::Mutex`를 써야 하는 것은 아니다. Tokio 문서도 "일반적인 믿음과 달리, async 코드에서도 표준 라이브러리 `Mutex`를 쓰는 것이 괜찮고 흔히 더 선호된다"고 적는다. 기준은 **잠금을 쥔 채 `.await` 해야 하는가**다.

```rust
use std::sync::{Arc, Mutex};
use std::time::Duration;

// 1) 짧게 잡고 바로 놓는 공유 상태: std::sync::Mutex로 충분하다
async fn incr(hits: Arc<Mutex<u64>>) {
    {
        let mut n = hits.lock().unwrap();
        *n += 1;
    } // .await 전에 guard가 drop된다
    tokio::time::sleep(Duration::from_millis(1)).await;
}

// 2) 잠근 채로 .await 해야 한다면: tokio::sync::Mutex
async fn send_in_order(conn: Arc<tokio::sync::Mutex<Vec<String>>>, msg: String) {
    let mut c = conn.lock().await; // 잠금을 기다리는 동안 스레드를 막지 않는다
    tokio::time::sleep(Duration::from_millis(1)).await; // 잠금을 쥔 채 I/O
    c.push(msg);
}
```

두 함수를 각각 `tokio::spawn`으로 100번, 3번 실행하면 `hits = 100`, `sent = 3`이 나온다(`main` 생략). 5.2절의 컴파일 에러는 1번처럼 **블록으로 guard의 범위를 `.await` 앞에서 끝내면** 사라진다.

| | `std::sync::Mutex` | `tokio::sync::Mutex` |
|---|---|---|
| `lock()` | 스레드를 블로킹한다 | `.await`로 기다리고 스레드는 놓아준다 |
| guard를 `.await` 너머로 | 피해야 한다 (`spawn` 시 `Send` 에러) | 이 용도로 설계됐다 |
| 비용 | 더 싸다 | 더 비싸다 |
| 쓰는 곳 | 메모리 안의 데이터(카운터, 캐시 맵) | DB 연결처럼 잠근 채 I/O를 해야 하는 자원 |

Tokio 문서는 공유 I/O 자원이라면 **그 자원을 소유한 태스크 하나를 두고 채널로 요청하는 방식**이 더 나은 경우가 많다고 덧붙인다. 다음 절이 그 패턴이다.

---

## 9. 채널: mpsc, oneshot, broadcast

표준 `std::sync::mpsc`의 `recv()`는 스레드를 블로킹하므로 async 코드에서는 `tokio::sync`의 채널을 쓴다.

| 채널 | 방향 | 용도 |
|------|------|------|
| `mpsc` | 여러 개 → 하나 | 작업 큐, 태스크 하나에 명령 보내기 |
| `oneshot` | 하나 → 하나, 값 한 번 | 요청에 대한 응답 돌려받기 |
| `broadcast` | 여러 개 → 여러 개, 모두가 모든 값 수신 | 설정 변경, 종료 신호 |

```rust
use std::collections::HashMap;
use tokio::sync::{broadcast, mpsc, oneshot};

// mpsc + oneshot: 상태를 가진 태스크 하나에 요청을 보내고 응답을 받는다
enum Command {
    Incr { key: String },
    Get { key: String, reply: oneshot::Sender<u64> },
}

async fn counter_actor(mut rx: mpsc::Receiver<Command>) {
    let mut counts: HashMap<String, u64> = HashMap::new(); // 이 태스크만 소유 -> 잠금 불필요
    while let Some(cmd) = rx.recv().await {
        match cmd {
            Command::Incr { key } => *counts.entry(key).or_default() += 1,
            Command::Get { key, reply } => {
                let _ = reply.send(counts.get(&key).copied().unwrap_or(0));
            }
        }
    }
    println!("actor: 모든 Sender가 drop되어 종료");
}

#[tokio::main]
async fn main() {
    let (tx, rx) = mpsc::channel(32); // bounded: 가득 차면 send().await가 기다린다
    let actor = tokio::spawn(counter_actor(rx));

    for _ in 0..3 {
        tx.send(Command::Incr { key: "/orders".into() }).await.unwrap();
    }
    let (reply_tx, reply_rx) = oneshot::channel();
    tx.send(Command::Get { key: "/orders".into(), reply: reply_tx }).await.unwrap();
    println!("/orders = {}", reply_rx.await.unwrap());
    drop(tx);
    actor.await.unwrap();

    // broadcast: 모든 구독자가 모든 메시지를 받는다. 느린 구독자는 Lagged를 받는다
    let (btx, mut fast) = broadcast::channel::<u32>(2);
    let mut slow = btx.subscribe();
    for v in 1..=4 {
        btx.send(v).unwrap();
        println!("fast <- {:?}", fast.recv().await);
    }
    println!("slow <- {:?}", slow.recv().await);
    println!("slow <- {:?}", slow.recv().await);
}
```

```text
/orders = 3
actor: 모든 Sender가 drop되어 종료
fast <- Ok(1)
fast <- Ok(2)
fast <- Ok(3)
fast <- Ok(4)
slow <- Err(Lagged(2))
slow <- Ok(3)
```

- `counts`는 `counter_actor`만 소유하므로 `Mutex`가 필요 없다. `Get` 안에 `oneshot::Sender`를 넣어 보내고 `reply_rx.await`로 응답을 기다린다.
- 모든 `Sender`가 drop되면 `recv()`가 `None`을 돌려주고 루프가 끝난다.
- 용량 2인 `broadcast`에서 `slow`는 오래된 값 2개를 놓쳤다는 `Lagged(2)`를 받고 3부터 다시 읽는다. 보내는 쪽이 멈추지 않는 대신 느린 쪽이 값을 잃는다.

Kotlin `Channel`의 용량과 오버플로 전략은 [Kotlin Flow와 Channel](/2026/12/07/kotlin-flow-channel/#22-용량capacity과-오버플로-전략)에서 다뤘다. bounded `mpsc`는 가득 차면 `send().await`가 기다리는 쪽, `broadcast`는 오래된 값을 버리는 쪽에 가깝다.

---

## 10. 블로킹 작업: spawn_blocking

한 태스크가 워커 스레드를 블로킹하면 그 스레드의 다른 태스크도 모두 멈춘다. Kotlin에서 `Dispatchers.Default` 위에서 JDBC를 호출하면 안 되는 것과 같은 이유다.

```rust
use std::time::{Duration, Instant};

fn hash_password(pw: &str) -> u64 {
    std::thread::sleep(Duration::from_millis(300)); // CPU를 오래 쓰는 동기 작업 흉내
    pw.len() as u64
}

async fn heartbeat(start: Instant) {
    for _ in 0..3 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        println!("  heartbeat at {}ms", start.elapsed().as_millis());
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    println!("async 안에서 직접 호출:");
    let start = Instant::now();
    let hb = tokio::spawn(heartbeat(start));
    tokio::task::yield_now().await; // heartbeat가 먼저 타이머를 걸게 한다
    let h = hash_password("hunter2"); // 런타임 스레드를 300ms 동안 막는다
    println!("  hash = {h} at {}ms", start.elapsed().as_millis());
    hb.await.unwrap();

    println!("spawn_blocking:");
    let start = Instant::now();
    let hb = tokio::spawn(heartbeat(start));
    let h = tokio::task::spawn_blocking(|| hash_password("hunter2")).await.unwrap();
    println!("  hash = {h} at {}ms", start.elapsed().as_millis());
    hb.await.unwrap();
}
```

```text
async 안에서 직접 호출:
  hash = 7 at 305ms
  heartbeat at 305ms
  heartbeat at 407ms
  heartbeat at 509ms
spawn_blocking:
  heartbeat at 101ms
  heartbeat at 203ms
  hash = 7 at 301ms
  heartbeat at 305ms
```

첫 번째 경우 100ms마다 와야 할 heartbeat가 300ms 동안 한 번도 실행되지 못했다. `spawn_blocking`은 동기 클로저를 **블로킹 전용 스레드 풀**(기본 최대 512개, `max_blocking_threads`로 조정)에서 실행한다. multi_thread 런타임이면 증상이 덜 드러나지만, 워커 수만큼 블로킹 호출이 겹치면 같은 일이 생긴다.

동기 파일 I/O, 동기 DB 드라이버, 비밀번호 해싱 같은 무거운 CPU 작업이 대상이다. 이미 시작된 `spawn_blocking` 작업은 `.await` 지점이 없으므로 `abort()`로 멈출 수 없다.

---

## 11. Pin: 왜 필요하고, 어디서 마주치나

async 블록 안에서 `let header = &buf[..16];`처럼 지역 변수를 빌린 채 `.await`하면, future 값 안에 `buf`와 **같은 future 안의 `buf`를 가리키는 참조**가 함께 저장된다. 자기 참조 구조다. 이 future를 메모리의 다른 위치로 옮기면 참조는 옛 주소를 가리킨 채 남는다. 그래서 "**poll을 시작한 future는 옮기지 않는다**"는 약속이 필요하고, 그것을 타입으로 표현한 것이 `Pin`이다. 옮겨도 안전한 타입은 `Unpin`을 구현하며(대부분의 일반 타입), `async fn`과 async 블록이 만드는 future는 `Unpin`이 아니다. 정확한 규칙은 [std::pin 문서](https://doc.rust-lang.org/std/pin/index.html)에 있고, 실무에서는 아래 두 상황이 대부분이다.

**1) `select!` 루프에서 같은 future를 계속 쓸 때.** 반복 전체에 걸친 마감 시간처럼 같은 future를 여러 번 poll하려면 `&mut`로 빌려 넣는데, 그대로는 에러가 난다.

```rust
let deadline = sleep(Duration::from_millis(35));
loop {
    tokio::select! {
        _ = &mut deadline => break,
        _ = sleep(Duration::from_millis(10)) => {}
    }
}
```

```text
error[E0277]: `PhantomPinned` cannot be unpinned
  --> src/bin/e4_unpin.rs:8:9
(중략)
   = note: consider using the `pin!` macro
           consider using `Box::pin` if you need to access the pinned value outside of the current scope
   = note: required because it appears within the type `(PhantomData<&()>, PhantomPinned)`
   = note: required for `Sleep` to implement `Unpin`
   = note: required for `&mut Sleep` to implement `Future`
```

`&mut F`가 `Future`가 되려면 `F: Unpin`이어야 하는데 Tokio의 `Sleep`은 아니다. `let deadline = ...;` 다음 줄에 `tokio::pin!(deadline);`을 넣어 스택에 고정하면 컴파일되고, 10ms tick을 세어 보면 5번 실행에서 2번 또는 3번이 나왔다(반복마다 새 타이머를 만들어 오버헤드가 쌓이므로 35ms 경계에서 갈린다). `std::pin::pin!`도 같은 일을 한다.

**2) 서로 다른 future를 한 컬렉션에 담을 때.** async 블록마다 익명 타입이 달라서 트레이트 객체로 감싸야 하는데, poll하려면 고정되어야 하므로 `Box::pin`을 쓴다. 힙에 있는 값은 `Box`가 옮겨져도 주소가 그대로다.

```rust
type BoxFut = Pin<Box<dyn Future<Output = String> + Send>>;

fn check(name: &'static str, ms: u64) -> BoxFut {
    Box::pin(async move {
        sleep(Duration::from_millis(ms)).await;
        format!("{name} ok")
    })
}

// main 안에서
let checks: Vec<BoxFut> = vec![check("db", 10), check("redis", 5)];
for c in checks {
    println!("{}", c.await); // db ok, redis ok
}
```

`Pin<Box<dyn Future<Output = T> + Send>>`는 트레이트에서 future를 반환하거나 재귀 async 함수를 쓸 때도 자주 보는 타입이다.

---

## 12. Kotlin 코루틴과 나란히 보기

| 항목 | Kotlin 코루틴 | Rust async + Tokio |
|------|---------------|---------------------|
| 비동기 함수 | `suspend fun`. 호출하면 그 자리에서 실행 | `async fn`. future 값만 만들고 poll되기 전엔 실행 안 됨 |
| 병렬 실행 | `launch`, `async`(기본은 즉시 스케줄) | `tokio::spawn`, 같은 태스크 안의 `join!`/`select!` |
| 구조적 동시성 | 기본. 부모가 자식을 기다리고 실패가 전파된다 | 기본 아님. `spawn`한 태스크는 분리되고 panic은 `JoinError`로만 돌아온다. `JoinSet`으로 범위를 묶는다 |
| 취소 방식 | 협력적. 취소 가능한 suspend 함수(kotlinx의 suspend 함수들)가 `CancellationException`을 던지고 `finally` 실행 | drop 기반. 멈춘 `.await` 지점에서 future가 버려지고 `Drop` 실행 |
| 취소 안 되는 구간 | 일시 중단 지점 없는 CPU 루프 | `.await` 없는 CPU 루프, `spawn_blocking` |
| 타임아웃 | `withTimeout`이 예외를 던진다 | `timeout`이 `Err(Elapsed)` 반환 |
| 블로킹 작업 | `withContext(Dispatchers.IO)` | `spawn_blocking` |
| 스레드 안전성 검사 | 런타임과 코드 리뷰 | 컴파일러 (`spawn`의 `Send + 'static`) |

두 모델 모두 취소는 일시 중단 지점에서만 일어난다. 다른 것은 그 순간이다. Kotlin은 취소 가능한 suspend 함수가 `CancellationException`을 던져 `catch`/`finally`로 반응할 기회를 주고, 그 예외를 삼키면 취소가 무시되는 함정이 있다. Rust는 future를 통째로 버리므로 삼킬 예외가 없는 대신, 정리는 `Drop`에서만 할 수 있고 `Drop`은 async가 아니어서 정리 중에 `.await`를 할 수 없다.

---

## 13. 흔한 함정

**async 안에서 블로킹하기.** `std::thread::sleep`, `std::fs`, 동기 HTTP·DB 클라이언트, 무거운 계산을 그대로 부르면 컴파일러는 아무 말도 하지 않고 런타임 스레드만 멈춘다(10절). async 버전(`tokio::time::sleep`, `tokio::fs`)을 쓰거나 `spawn_blocking`으로 보낸다.

**std MutexGuard를 .await 너머로 들고 가기.** 5.2절은 `spawn`의 `Send` 바운드 덕분에 에러가 났다. 그런데 같은 `incr`을 `&Mutex<u64>`로 받아 current_thread 런타임의 `main`에서 바로 `.await`하면 `Send` 검사가 없으므로 **컴파일되고** `hits = 1`을 출력한다. 하지만 같은 스레드의 다른 태스크가 그 사이에 같은 잠금을 잡으려 하면 스레드를 블로킹한 채 기다리고, 잠금을 쥔 태스크는 스레드를 다시 얻지 못해 데드락이 된다. 다행히 clippy가 기본으로 잡는다.

```text
warning: this `MutexGuard` is held across an await point
 --> src/bin/c1_lint.rs:5:9
  |
5 |     let mut n = hits.lock().unwrap();
  |         ^^^^^
  |
  = help: consider using an async-aware `Mutex` type or ensuring the `MutexGuard` is dropped before calling `await`
(중략)
  = note: `#[warn(clippy::await_holding_lock)]` on by default
```

**.await를 잊기.** Kotlin 습관대로 `save_audit_log("order 101 paid");`처럼 async 함수를 호출만 하면 아무것도 실행되지 않는다. 실행하면 다음 줄의 `done`만 출력되고 감사 로그는 남지 않는다. 에러가 아니라 경고다.

```text
warning: unused implementer of `Future` that must be used
 --> src/bin/w1_forget.rs:7:5
  |
7 |     save_audit_log("order 101 paid");
  |     ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
  |
  = note: futures do nothing unless you `.await` or poll them
```

두 경고 모두 CI에서 `cargo clippy -- -D warnings`를 돌리면 빌드 실패가 된다.

**unbounded 채널.** `mpsc::unbounded_channel()`은 용량 제한이 없어 `send`가 항상 즉시 완료된다. 소비자가 느리면 메시지가 메모리에 끝없이 쌓여 OOM으로 이어질 수 있다. bounded 채널은 가득 차면 `send().await`가 기다리므로 생산자 속도가 소비자에 맞춰진다(백프레셔). 기본은 `mpsc::channel(n)`으로 둔다.

---

## 정리

- async는 OS 스레드 대신 **태스크**로 많은 I/O 대기를 적은 스레드에서 처리한다. 런타임이 `Future`를 `poll`하고, `Waker`가 불려야 다시 poll한다.
- future는 **게으르다.** `async fn`은 상태 기계가 되고, `.await`를 넘어 사는 값이 future의 크기와 `Send` 여부를 정한다.
- Rust에는 내장 런타임이 없다. `tokio::spawn`은 `Send + 'static`을 요구하고, `spawn`한 태스크는 `JoinHandle`을 버려도 계속 돈다(범위는 `JoinSet`으로 묶는다).
- 취소는 **future를 drop하는 것**이다. `select!`와 `timeout`은 진 쪽을 drop한다.
- 잠금을 쥔 채 `.await`할 필요가 없으면 `std::sync::Mutex`, 필요하면 `tokio::sync::Mutex`. 블로킹 작업은 `spawn_blocking`, 채널은 기본을 bounded로 둔다.
- `Pin`은 자기 참조를 가질 수 있는 future를 옮기지 않겠다는 약속이고, 실무에서는 `pin!`과 `Box::pin`으로 대부분 해결된다.

이 시리즈의 다른 글로 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/), [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/), [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/), [이터레이터와 클로저](/2026/12/07/rust-iterators-closures/), [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/)가 있다. 시리즈 후반부로 [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/), [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/), [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)가 이어진다. 이어서 [모듈과 Cargo](/2026/12/14/rust-modules-cargo/), [테스트와 벤치마크](/2026/12/14/rust-testing-benchmarks/), [관측성과 배포](/2026/12/14/rust-observability-deployment/)에서 프로젝트 구성부터 운영까지 다룬다.

## 참고 자료

- [Tokio 튜토리얼](https://tokio.rs/tokio/tutorial)
- [tokio 1.54.1 API 문서](https://docs.rs/tokio/1.54.1/tokio/)
- [The Rust Programming Language, 17장 (async/await)](https://doc.rust-lang.org/book/ch17-00-async-await.html)
- [Asynchronous Programming in Rust (async book)](https://rust-lang.github.io/async-book/)
- [std::pin 모듈 문서](https://doc.rust-lang.org/std/pin/index.html)
- [Clippy lint: await_holding_lock](https://rust-lang.github.io/rust-clippy/master/index.html#await_holding_lock)
