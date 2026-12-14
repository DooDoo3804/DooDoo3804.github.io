---
title: "Rust 에러 처리와 동시성: Result, ?, 그리고 Send/Sync"
subtitle: "Java 예외와 비교한 Result/Option, thiserror·anyhow, 스레드·Arc<Mutex>·채널, async로 가는 길"
layout: post
date: "2026-12-07"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, result, option, error handling, thiserror, anyhow, panic, concurrency, send, sync, arc, mutex, mpsc, tokio"
description: "Java/Kotlin 개발자를 위한 Rust 에러 처리와 동시성 정리. Result·Option과 ? 연산자, From 변환, thiserror와 anyhow의 역할, panic과 Java 예외 비교, 스레드와 move 클로저, Send/Sync, Arc<Mutex<T>>, mpsc 채널, async/Tokio 입문 포인트를 실행한 예제로 설명합니다."
series: "Rust 마스터"
series_order: 3
tags:
  - Rust
  - Error Handling
  - Concurrency
  - Thread
  - Java
categories:
  - rust
---

## 들어가며

Java 백엔드에서 에러 처리는 대부분 예외다. 서비스 계층에서 `throw`하고, `@ControllerAdvice`에서 잡아 HTTP 응답으로 바꾼다. 동시성은 스레드 풀과 `synchronized`, `ConcurrentHashMap`, 그리고 요즘은 Kotlin 코루틴이나 가상 스레드로 다룬다. 공통점은 **실수해도 컴파일은 된다**는 것이다. 예외를 잡지 않거나, 스레드 안전하지 않은 `HashMap`을 여러 스레드에서 수정해도 빌드는 통과한다.

Rust는 두 영역 모두 타입 시스템으로 끌어올린다. 실패할 수 있는 함수는 반환 타입이 `Result`이고, 스레드 사이로 넘길 수 없는 값은 넘기는 순간 컴파일 에러가 난다. 이 글은 그 두 가지를 정리한다. [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/)과 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/)에서 다룬 move, `From`, `Arc`, `Mutex`가 여기서 실제로 쓰인다.

**실행 환경:** `rustc 1.98.1`, edition 2024. 외부 크레이트는 `thiserror 2.0.21`, `anyhow 1.0.105`, `tokio 1.54.1`(features: `macros`, `rt-multi-thread`, `time`)을 썼다. 모든 예제는 Cargo 프로젝트에서 `cargo run`으로 실행했고, 에러 예제는 `rustc --edition 2024`로 컴파일한 출력을 그대로 붙였다. 출력의 로컬 경로는 가렸고, panic 출력의 thread id는 실행할 때마다 바뀐다.

---

## 1. Option과 Result: 실패를 반환 타입에 적는다

safe Rust에는 null 참조도, Java식 예외도 없다. 대신 두 개의 열거형(enum)을 쓴다.

```rust
enum Option<T> { Some(T), None }       // 값이 없을 수 있다
enum Result<T, E> { Ok(T), Err(E) }    // 실패할 수 있다
```

```rust
use std::collections::HashMap;

fn find_email(users: &HashMap<u64, String>, id: u64) -> Option<&String> {
    users.get(&id)
}

fn parse_port(raw: &str) -> Result<u16, std::num::ParseIntError> {
    raw.trim().parse::<u16>()
}

fn main() {
    let mut users = HashMap::new();
    users.insert(1, String::from("a@example.com"));

    match find_email(&users, 1) {
        Some(email) => println!("found: {email}"),
        None => println!("not found"),
    }
    let fallback = find_email(&users, 99).map(|s| s.as_str()).unwrap_or("unknown");
    println!("fallback: {fallback}");

    for raw in ["8080", "99999", "abc"] {
        match parse_port(raw) {
            Ok(port) => println!("{raw} -> Ok({port})"),
            Err(e) => println!("{raw} -> Err({e})"),
        }
    }
}
```

```text
found: a@example.com
fallback: unknown
8080 -> Ok(8080)
99999 -> Err(number too large to fit in target type)
abc -> Err(invalid digit found in string)
```

- `Option<T>`는 Kotlin의 `T?`, Java의 `Optional<T>`에 해당한다. 차이는 safe Rust의 참조(`&T`)에는 null이 없고, 값이 없을 수 있음은 **`Option`으로만** 표현한다는 점이다.
- `Result<T, E>`는 실패 이유(`E`)를 타입으로 들고 다닌다. `Result`를 반환하는 함수를 호출만 하고 반환값을 버리면(`parse_port("80");`) `unused_must_use` 경고가 난다. 변수에 담아 두고 쓰지 않으면(`let r = parse_port("80");`) 일반적인 `unused_variables` 경고만 나므로 주의한다. `match`에서 `Ok`나 `Err` 중 하나를 빠뜨리면 패턴 누락 에러(E0004)가 난다. (에러 타입이 `Infallible`처럼 값이 존재할 수 없는 타입이면 Rust 1.82부터 `Err` 갈래를 생략할 수 있다.)
- `map`, `unwrap_or`, `and_then`, `ok_or` 같은 조합 메서드는 Kotlin의 `?.let { }`, `?:`와 비슷한 역할을 한다.

---

## 2. `?` 연산자와 From 변환

`match`를 매번 쓰면 장황하다. `?`는 **"`Ok`면 값을 꺼내고, `Err`면 그 자리에서 반환한다"**는 축약이다. 반환하기 전에 에러를 `From::from`으로 변환한다는 점이 핵심이다.

```rust
use std::fmt;
use std::num::ParseIntError;

#[derive(Debug)]
enum ConfigError {
    Missing(&'static str),
    BadNumber(ParseIntError),
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            ConfigError::Missing(key) => write!(f, "설정 누락: {key}"),
            ConfigError::BadNumber(e) => write!(f, "숫자 형식 오류: {e}"),
        }
    }
}

impl std::error::Error for ConfigError {}

// ?는 Err를 만나면 From::from으로 변환한 뒤 바로 return 한다
impl From<ParseIntError> for ConfigError {
    fn from(e: ParseIntError) -> Self {
        ConfigError::BadNumber(e)
    }
}

fn lookup(env: &[(&'static str, &'static str)], key: &'static str) -> Option<&'static str> {
    env.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

fn load_pool_size(env: &[(&'static str, &'static str)]) -> Result<u32, ConfigError> {
    let raw = lookup(env, "POOL_SIZE").ok_or(ConfigError::Missing("POOL_SIZE"))?;
    let size: u32 = raw.parse()?; // ParseIntError -> ConfigError 자동 변환
    Ok(size)
}

fn main() {
    let cases: [&[(&str, &str)]; 3] = [
        &[("POOL_SIZE", "16")],
        &[("POOL_SIZE", "sixteen")],
        &[],
    ];
    for env in cases {
        match load_pool_size(env) {
            Ok(n) => println!("Ok({n})"),
            Err(e) => println!("Err: {e}  /  {e:?}"),
        }
    }
}
```

```text
Ok(16)
Err: 숫자 형식 오류: invalid digit found in string  /  BadNumber(ParseIntError { kind: InvalidDigit })
Err: 설정 누락: POOL_SIZE  /  Missing("POOL_SIZE")
```

`raw.parse()?` 한 줄은 대략 다음과 같이 펼쳐진다.

```rust
let size: u32 = match raw.parse::<u32>() {
    Ok(v) => v,
    Err(e) => return Err(From::from(e)), // ParseIntError → ConfigError
};
```

[라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#6-자주-쓰는-표준-트레이트)에서 다룬 `From` 트레이트가 여기서 쓰인다. 하위 계층의 에러(`ParseIntError`, `std::io::Error`, DB 드라이버 에러)를 내 도메인 에러로 바꾸는 규칙을 `From`으로 한 번 정의해 두면, 호출하는 곳에서는 `?`만 붙이면 된다. Java에서 `catch (NumberFormatException e) { throw new ConfigException(e); }`로 감싸던 일을 타입 변환 규칙으로 옮긴 셈이다.

`?`는 `Option`을 반환하는 함수 안에서 `Option`에도 쓸 수 있다. [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#2-참조를-들고-있는-구조체)의 로그 파서에 나온 `raw.split_once(' ')?`가 그 예다. 단, `Result`를 반환하는 함수에서 `Option`에 `?`를 바로 쓸 수는 없고, 위 예제처럼 `ok_or`로 `Result`로 바꾼 뒤 쓴다.

---

## 3. thiserror와 anyhow: 직접 만들 것과 맡길 것

위 `ConfigError`는 `Display`, `Error`, `From`을 모두 손으로 구현했다. 에러 종류가 늘어나면 이 반복이 부담이 된다. 이 반복을 줄이는 크레이트로 `thiserror`와 `anyhow`가 널리 쓰인다. 둘은 경쟁 관계가 아니라 역할이 다르다.

| 크레이트 | 하는 일 | 주로 쓰는 곳 |
|----------|---------|-------------|
| `thiserror` | `#[derive(Error)]` 매크로로 **내가 정의한 에러 타입**에 `Display`, `std::error::Error`, `From` 구현을 생성한다. 결과물은 직접 손으로 쓴 것과 같은 일반 enum/struct다 | 라이브러리, 또는 호출자가 에러 종류별로 분기해야 하는 도메인 계층 |
| `anyhow` | 어떤 에러든 담을 수 있는 `anyhow::Error` 타입과 `.context()`로 맥락을 덧붙이는 기능을 제공한다 | 애플리케이션 최상위(`main`, 핸들러), 에러를 종류별로 분기하기보다 기록하고 보고하는 곳 |

두 크레이트의 문서도 같은 기준을 제시한다. 호출자가 에러를 구분해야 하면 `thiserror`로 타입을 설계하고, 그냥 전파하고 보고하면 되는 애플리케이션 코드에서는 `anyhow`를 쓴다.

### 3.1 thiserror

```rust
use thiserror::Error;

#[derive(Debug, Error)]
enum OrderError {
    #[error("주문 {0}을(를) 찾을 수 없음")]
    NotFound(u64),
    #[error("재고 부족: 요청 {requested}, 남은 수량 {available}")]
    OutOfStock { requested: u32, available: u32 },
    #[error("수량 파싱 실패")]
    Parse(#[from] std::num::ParseIntError),
}

fn place_order(id: u64, qty_raw: &str) -> Result<u32, OrderError> {
    if id == 0 {
        return Err(OrderError::NotFound(id));
    }
    let qty: u32 = qty_raw.parse()?; // #[from] 덕분에 자동 변환
    let available = 3;
    if qty > available {
        return Err(OrderError::OutOfStock { requested: qty, available });
    }
    Ok(qty)
}

fn main() {
    for (id, qty) in [(1, "2"), (0, "1"), (1, "x"), (1, "10")] {
        match place_order(id, qty) {
            Ok(n) => println!("ok: {n}개"),
            Err(OrderError::OutOfStock { available, .. }) => {
                println!("재고 부족 분기 처리, 남은 수량 = {available}")
            }
            Err(e) => println!("err: {e}"),
        }
    }
}
```

```text
ok: 2개
err: 주문 0을(를) 찾을 수 없음
err: 수량 파싱 실패
재고 부족 분기 처리, 남은 수량 = 3
```

- `#[error("...")]`가 `Display` 구현이 된다.
- `#[from]`이 `From<ParseIntError> for OrderError`를 생성하므로 `?`가 바로 동작한다.
- 호출자는 `match`로 `OutOfStock`만 골라 다르게 처리할 수 있다. Java에서 예외 클래스 계층을 만들고 `catch (OutOfStockException e)`로 분기하던 것에 해당한다. 차이는 **어떤 에러가 가능한지가 반환 타입에 모두 드러난다**는 점이다.

### 3.2 anyhow

```rust
use anyhow::{Context, Result, bail};

fn read_timeout(raw: Option<&str>) -> Result<u64> {
    let raw = raw.context("TIMEOUT_MS 환경 변수가 없음")?;
    let ms: u64 = raw
        .parse()
        .with_context(|| format!("TIMEOUT_MS 값 {raw:?}을(를) 숫자로 읽을 수 없음"))?;
    if ms == 0 {
        bail!("TIMEOUT_MS는 0일 수 없음");
    }
    Ok(ms)
}

fn main() {
    for raw in [Some("3000"), Some("3s"), Some("0"), None] {
        match read_timeout(raw) {
            Ok(ms) => println!("ok: {ms}ms"),
            Err(e) => println!("err: {e:#}"),
        }
    }
}
```

```text
ok: 3000ms
err: TIMEOUT_MS 값 "3s"을(를) 숫자로 읽을 수 없음: invalid digit found in string
err: TIMEOUT_MS는 0일 수 없음
err: TIMEOUT_MS 환경 변수가 없음
```

- `anyhow::Result<T>`는 `Result<T, anyhow::Error>`의 별칭이다. `std::error::Error + Send + Sync + 'static`을 만족하는 에러라면 무엇이든 `?`로 담을 수 있다.
- `.context()` / `.with_context()`는 원래 에러를 감싸 맥락을 덧붙인다. `{e:#}`로 출력하면 "맥락: 원인" 형태로 원인 체인이 함께 나온다. Java의 `new RuntimeException("설정 읽기 실패", cause)`와 비슷하다.
- `Option`에도 `.context()`를 쓸 수 있어서 `None`을 에러로 바꾸는 데 편하다.
- `bail!`은 `return Err(anyhow!(...))`의 축약이다.

대신 `anyhow::Error`는 구체 타입이 지워져 있어서 호출자가 `match`로 종류를 구분하기 어렵다(`downcast_ref`로 꺼낼 수는 있다). 그래서 **도메인 계층은 `thiserror`, 바깥쪽 애플리케이션 계층은 `anyhow`**로 나누는 구성이 흔하다.

---

## 4. panic, Result, 그리고 Java 예외

Rust에도 "실행을 중단하는" 수단이 있다. `panic!`이다.

```rust
fn main() {
    let ports: Vec<u16> = vec![8080, 8081];
    let idx = 5;
    println!("port = {}", ports[idx]); // 범위 밖 인덱스 → panic
}
```

```text
thread 'main' (31329351) panicked at src/bin/p3_panic.rs:4:32:
index out of bounds: the len is 2 but the index is 5
note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
```

이 프로그램은 종료 코드 101로 끝났다. panic은 **복구를 기대하지 않는 버그**를 위한 것이다. 배열 범위 초과, `unwrap()`한 값이 `None`/`Err`인 경우, 불변식(invariant)이 깨진 경우 등이다.

기본 설정에서 panic은 해당 스레드의 스택을 되감으며(unwinding) 값들을 drop한다. 다른 스레드에서 난 panic은 그 스레드만 끝내고, `join()`이 `Err`로 알려준다. `Cargo.toml`의 `[profile]`에 `panic = "abort"`를 설정하면 되감기 없이 즉시 프로세스를 끝낸다. 이 모드에서는 `catch_unwind`로도 panic을 잡을 수 없다.

| 관점 | Java checked 예외 | Java unchecked / Kotlin 예외 | Rust `Result` | Rust `panic!` |
|------|------------------|-----------------------------|---------------|---------------|
| 용도 | 예상 가능한 실패 | 버그, 또는 처리 강제를 원치 않는 실패 | 예상 가능한 실패 | 버그, 복구 불가 상태 |
| 시그니처에 드러남 | `throws`로 드러남 | 드러나지 않음 (Kotlin은 checked 예외 없음) | 반환 타입으로 드러남 | 드러나지 않음 |
| 처리 강제 | 컴파일러가 강제 | 강제 안 함 | 값을 꺼내려면 처리해야 함 (`match`, `?`, `unwrap`) | - |
| 전파 방식 | 스택을 거슬러 올라감 (암묵적) | 스택을 거슬러 올라감 (암묵적) | 반환값으로 전달, `?`로 명시적 전파 | 스레드 스택 되감기 또는 abort |
| 잡기 | `catch` | `catch` | `match` / 조합 메서드 | `catch_unwind`가 있지만 일반적인 에러 처리 용도가 아님 (abort 모드에서는 잡을 수 없음) |

`unwrap()`과 `expect("메시지")`는 `Err`/`None`이면 panic하는 지름길이다. 테스트, 프로토타입, 그리고 "여기서 실패하면 그건 버그"라고 확신할 수 있는 곳에만 쓰고, 운영 코드의 일반적인 실패 경로에는 `?`를 쓴다.

---

## 5. 스레드와 move 클로저

이제 동시성이다. `std::thread::spawn`은 OS 스레드를 하나 만든다.

```rust
use std::thread;

fn main() {
    let regions = vec!["seoul", "tokyo", "virginia"];

    let handles: Vec<_> = regions
        .into_iter()
        .map(|region| {
            // move: region을 빌리지 않고 값으로 가져간다 (&'static str라 복사된다)
            thread::spawn(move || format!("{region} 헬스체크 완료"))
        })
        .collect();

    for h in handles {
        println!("{}", h.join().unwrap());
    }
}
```

```text
seoul 헬스체크 완료
tokyo 헬스체크 완료
virginia 헬스체크 완료
```

`join()`은 스레드가 반환한 값을 `Result`로 돌려준다. 스레드가 panic했으면 `Err`다. 출력이 입력 순서대로인 것은 `join`을 순서대로 불렀기 때문이며, 스레드 실행 순서와는 관계없다.

`move`를 빼면 어떻게 될까?

```rust
use std::thread;

fn main() {
    let region = String::from("seoul");
    let handle = thread::spawn(|| {
        println!("{region} 헬스체크");
    });
    handle.join().unwrap();
}
```

```text
error[E0373]: closure may outlive the current function, but it borrows `region`, which is owned by the current function
 --> e0373.rs:5:32
  |
5 |     let handle = thread::spawn(|| {
  |                                ^^ may outlive borrowed value `region`
6 |         println!("{region} 헬스체크");
  |                    ------ `region` is borrowed here
  |
note: function requires argument type to outlive `'static`
 --> e0373.rs:5:18
  |
5 |       let handle = thread::spawn(|| {
  |  __________________^
6 | |         println!("{region} 헬스체크");
7 | |     });
  | |______^
help: to force the closure to take ownership of `region` (and any other referenced variables), use the `move` keyword
  |
5 |     let handle = thread::spawn(move || {
  |                                ++++

error: aborting due to 1 previous error

For more information about this error, try `rustc --explain E0373`.
```

클로저는 기본적으로 바깥 변수를 **빌린다**. 그런데 새 스레드는 `main`보다 오래 살 수 있으므로, `main`의 지역 변수를 빌린 클로저는 넘길 수 없다. 에러의 note에 나온 "`'static`"이 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#3-static의-두-가지-의미)에서 다룬 `T: 'static` 바운드다. `move`로 소유권을 클로저 안으로 옮기면 해결된다.

Java에서는 람다가 캡처하는 지역 변수가 effectively final이기만 하면 되고, 캡처된 객체는 GC가 살려 둔다. Rust는 "누가 이 값을 소유하는가"를 스레드 경계에서도 따진다.

> 지역 데이터를 빌린 채로 스레드를 쓰고 싶다면 Rust 1.63부터 안정화된 `std::thread::scope`가 있다. 스코프가 끝나기 전에 모든 스레드가 join된다는 것이 보장되므로 `'static` 제약 없이 빌릴 수 있다.

---

## 6. Send와 Sync: 컴파일러가 아는 스레드 안전성

`thread::spawn` 시그니처의 바운드를 한곳에 모으면 다음과 같다. (표준 라이브러리 소스에서는 `where` 절이 여러 줄로 나뉘어 있다.)

```rust
pub fn spawn<F, T>(f: F) -> JoinHandle<T>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
```

여기 나온 `Send`와 짝인 `Sync`는 **마커 트레이트**다. 메서드가 없고, 컴파일러가 타입 구성에 따라 자동으로 구현 여부를 정한다.

| 트레이트 | 의미 | 구현하지 않는 대표 타입 |
|----------|------|------------------------|
| `Send` | 이 타입의 값을 **다른 스레드로 옮겨도** 안전하다 | `Rc<T>`, 원시 포인터 |
| `Sync` | 이 타입의 `&T`를 **여러 스레드가 동시에 가져도** 안전하다 (`&T`가 `Send`) | `Rc<T>`, `Cell<T>`, `RefCell<T>` |

### 6.1 왜 Rc는 Send가 아닌가

```rust
use std::rc::Rc;
use std::thread;

fn main() {
    let config = Rc::new(String::from("pool=16"));
    let cloned = Rc::clone(&config);
    let handle = thread::spawn(move || {
        println!("{cloned}");
    });
    handle.join().unwrap();
}
```

```text
error[E0277]: `Rc<String>` cannot be sent between threads safely
   --> e0277_rc.rs:7:32
    |
  7 |       let handle = thread::spawn(move || {
    |                    ------------- ^------
    |                    |             |
    |  __________________|_____________within this `{closure@e0277_rc.rs:7:32: 7:39}`
    | |                  |
    | |                  required by a bound introduced by this call
  8 | |         println!("{cloned}");
  9 | |     });
    | |_____^ `Rc<String>` cannot be sent between threads safely
    |
    = help: within `{closure@e0277_rc.rs:7:32: 7:39}`, the trait `Send` is not implemented for `Rc<String>`
note: required because it's used within this closure
   --> e0277_rc.rs:7:32
    |
  7 |     let handle = thread::spawn(move || {
    |                                ^^^^^^^
note: required by a bound in `spawn`
   --> ~/.rustup/toolchains/<toolchain>/lib/rustlib/src/rust/library/std/src/thread/functions.rs:128:8
    |
125 | pub fn spawn<F, T>(f: F) -> JoinHandle<T>
    |        ----- required by a bound in this function
...
128 |     F: Send + 'static,
    |        ^^^^ required by this bound in `spawn`

error: aborting due to 1 previous error

For more information about this error, try `rustc --explain E0277`.
```

`Rc`의 참조 카운트는 **원자적이지 않은** 일반 정수 증감으로 관리된다. `config`와 `cloned`가 같은 카운트를 공유하는데, 두 스레드가 동시에 `Rc::clone`이나 drop을 하면 카운트 갱신이 경합하고, 값이 너무 일찍 해제되거나 영원히 해제되지 않을 수 있다. 그래서 표준 라이브러리는 `Rc`에 `Send`와 `Sync`를 구현하지 않았고, 컴파일러는 `Rc`가 든 클로저를 다른 스레드로 넘기는 것을 거부한다.

`Arc`(Atomically Reference Counted)는 같은 일을 원자적 연산으로 한다. 그만큼 카운트 증감 비용이 더 들기 때문에 단일 스레드용 `Rc`가 따로 있다.

Java에서 스레드 안전하지 않은 `HashMap`이나 `SimpleDateFormat`을 여러 스레드가 공유하면, 컴파일러는 아무 말도 하지 않고 문제는 운영 중에 간헐적으로 드러난다. Rust에서는 **스레드 안전하지 않은 타입을 공유하려는 시도 자체가 타입 에러**다. Rust가 "fearless concurrency"라고 부르는 것이 바로 이 지점이다.

---

## 7. Arc<Mutex<T>>: 공유 상태

여러 스레드가 하나의 카운터를 올리는 예제다.

```rust
use std::sync::{Arc, Mutex};
use std::thread;

fn main() {
    let counter = Arc::new(Mutex::new(0u64));
    let mut handles = Vec::new();

    for _ in 0..8 {
        let counter = Arc::clone(&counter);
        handles.push(thread::spawn(move || {
            for _ in 0..1_000 {
                *counter.lock().unwrap() += 1; // guard가 문장 끝에서 drop되며 잠금 해제
            }
        }));
    }
    for h in handles {
        h.join().unwrap();
    }
    println!("count = {}", *counter.lock().unwrap());
}
```

```text
count = 8000
```

- `Arc::clone(&counter)`로 스레드마다 소유자를 하나씩 만들고, 그것을 `move`로 클로저에 넘긴다.
- `lock()`은 `Result<MutexGuard<T>, _>`를 반환한다. 다른 스레드가 잠금을 쥔 채 panic하면 Mutex가 **poisoned** 상태가 되어 `Err`가 반환된다. 예제에서는 `unwrap()`으로 그 경우를 panic으로 처리했다.
- `MutexGuard`가 drop될 때 잠금이 풀린다. Java의 `lock.unlock()`을 `finally`에 넣는 것을 잊을 일이 없다.

`Arc` 없이 `Mutex`만 넘기면 무슨 일이 생길까?

```rust
use std::sync::Mutex;
use std::thread;

fn main() {
    let counter = Mutex::new(0);
    let mut handles = vec![];
    for _ in 0..2 {
        let handle = thread::spawn(move || {
            *counter.lock().unwrap() += 1;
        });
        handles.push(handle);
    }
    for h in handles {
        h.join().unwrap();
    }
}
```

```text
error[E0382]: use of moved value: `counter`
 --> e0382_mutex.rs:8:36
  |
5 |     let counter = Mutex::new(0);
  |         ------- move occurs because `counter` has type `std::sync::Mutex<i32>`, which does not implement the `Copy` trait
6 |     let mut handles = vec![];
7 |     for _ in 0..2 {
  |     ------------- inside of this loop
8 |         let handle = thread::spawn(move || {
  |                                    ^^^^^^^ value moved into closure here, in previous iteration of loop
9 |             *counter.lock().unwrap() += 1;
  |              ------- use occurs due to use in closure

error: aborting due to 1 previous error

For more information about this error, try `rustc --explain E0382`.
```

[소유권과 빌림](/2026/12/07/rust-ownership-borrowing/#32-e0382-옮겨-간-값을-다시-쓰면)에서 다룬 E0382 그대로다. 첫 번째 반복에서 `counter`가 클로저로 move되었으므로 두 번째 반복에서는 쓸 수 없다. **여러 소유자**가 필요하다는 뜻이고, 그 도구가 `Arc`다.

### 7.1 Rust가 막아 주지 않는 것

정직하게 짚어야 할 한계가 있다. Send/Sync와 빌림 규칙이 컴파일 단계에서 막는 것은 **데이터 레이스**(동기화 없이 같은 메모리에 동시 접근하고 그중 하나가 쓰기인 경우)다. 다음은 막지 않는다.

- **데드락**: 두 스레드가 `Mutex` 두 개를 반대 순서로 잡으면 Rust에서도 데드락이 난다.
- **논리적 경쟁 조건**: "잔액 확인"과 "출금"을 서로 다른 잠금 구간에서 하면, 각 접근은 안전해도 전체 로직은 틀릴 수 있다.
- **잠금을 오래 쥐는 성능 문제**: 잠금 범위 설계는 여전히 개발자 몫이다.

---

## 8. 채널(mpsc): 공유 대신 메시지로

상태를 공유하지 않고 메시지를 주고받는 방식도 있다. `std::sync::mpsc`는 **multi-producer, single-consumer** 채널이다.

```rust
use std::sync::mpsc;
use std::thread;

#[derive(Debug)]
enum Event {
    Paid { order_id: u64, worker: usize },
}

fn main() {
    let (tx, rx) = mpsc::channel::<Event>();

    for worker in 0..3 {
        let tx = tx.clone(); // 생산자마다 Sender 복제 (multi-producer)
        thread::spawn(move || {
            for i in 0..2 {
                let order_id = (worker as u64) * 100 + i;
                tx.send(Event::Paid { order_id, worker }).unwrap();
            }
        });
    }
    drop(tx); // 원본 Sender를 버려야 모든 Sender가 사라진 뒤 수신 루프가 끝난다

    let mut received: Vec<Event> = rx.iter().collect(); // 단일 consumer
    received.sort_by_key(|e| match e {
        Event::Paid { order_id, .. } => *order_id,
    });
    println!("총 {}건", received.len());
    for Event::Paid { order_id, worker } in &received {
        println!("worker {worker} -> order {order_id}");
    }
}
```

```text
총 6건
worker 0 -> order 0
worker 0 -> order 1
worker 1 -> order 100
worker 1 -> order 101
worker 2 -> order 200
worker 2 -> order 201
```

- 받는 순서는 스레드 스케줄링에 따라 달라지므로 출력 전에 정렬했다.
- `tx.send(value)`는 `value`의 **소유권을 채널로 옮긴다.** 보낸 뒤에는 보낸 쪽에서 그 값을 쓸 수 없으므로, 보낸 객체를 계속 수정하는 Java식 실수가 컴파일 단계에서 막힌다.
- `rx.iter()`는 모든 `Sender`가 drop되면 끝난다. 그래서 `main`이 들고 있던 원본 `tx`를 `drop(tx)`로 버렸다. 이 줄을 빼면 `main`의 `tx`가 살아 있으므로 수신 루프가 영원히 기다린다.

Java로 치면 `BlockingQueue`에 생산자 여럿, 소비자 하나를 붙인 구조다. Kotlin 코루틴의 `Channel`과도 개념이 비슷하다.

| 상황 | Rust | Java/Kotlin에서 가까운 것 |
|------|------|--------------------------|
| 여러 스레드가 같은 값을 수정 | `Arc<Mutex<T>>`, `Arc<RwLock<T>>` | `synchronized`, `ReentrantLock`, `ReadWriteLock` |
| 단순 카운터·플래그 | `Arc<AtomicU64>` 등 `std::sync::atomic` | `AtomicLong`, `AtomicBoolean` |
| 작업을 넘기고 결과 수집 | `mpsc::channel`, `JoinHandle` | `BlockingQueue`, `ExecutorService` + `Future`, 코루틴 `Channel` |
| 스레드 안전성 검사 | 컴파일러 (`Send`/`Sync`) | 문서, 코드 리뷰, 런타임 |

---

## 9. 다음 단계: async/await와 Tokio

지금까지 본 것은 OS 스레드 기반 동시성이다. 웹 서버처럼 대부분의 시간을 I/O 대기로 보내는 작업이 아주 많을 때는 Rust에서도 `async`/`await`를 쓴다. 이 글에서는 존재와 모양만 확인하고, 자세한 내용은 [async/await와 Tokio](/2026/12/07/rust-async-tokio/)에서 다룬다.

```rust
use std::time::Duration;

async fn fetch_price(sku: &str) -> u32 {
    tokio::time::sleep(Duration::from_millis(50)).await; // I/O 대기를 흉내
    sku.len() as u32 * 1_000
}

#[tokio::main]
async fn main() {
    let (a, b) = tokio::join!(fetch_price("A-100"), fetch_price("B-2"));
    println!("a = {a}, b = {b}");
}
```

```text
a = 5000, b = 3000
```

이 예제에서 확인할 수 있는 사실은 다음 정도다.

- `async fn`은 호출하면 바로 실행되지 않고 **`Future` 값을 반환**한다. `.await`하거나 `join!` 같은 것으로 기다릴 때 진행된다.
- Rust 표준 라이브러리는 `Future` 트레이트와 `async`/`await` 문법은 제공하지만, I/O 이벤트 루프와 타이머를 갖춘 범용 비동기 런타임은 포함하지 않는다. 그래서 `tokio` 같은 런타임 크레이트를 쓰고, `#[tokio::main]`이 그 런타임을 띄워 `main`을 실행한다.
- `tokio::join!`은 두 `Future`를 동시에 진행시키고 둘 다 끝나면 결과를 튜플로 돌려준다.

Kotlin의 `suspend` 함수와 `async { }`/`await()`를 써 봤다면 모양이 익숙할 것이다([Kotlin Coroutines 실전 가이드](/2026/04/01/kotlin-coroutines-guide/) 참고). 다만 실행 모델, 취소 방식, `Send` 바운드가 async 코드에 어떻게 작용하는지 등은 코루틴과 다른 점이 많아서, 이 글의 범위를 넘는다([async/await와 Tokio](/2026/12/07/rust-async-tokio/) 참고). 시작점으로는 [Tokio 튜토리얼](https://tokio.rs/tokio/tutorial)과 The Rust Programming Language의 [async/await 장](https://doc.rust-lang.org/book/ch17-00-async-await.html)이 좋다.

---

## 정리

- safe Rust는 null 참조와 Java식 예외 대신 `Option<T>`과 `Result<T, E>`를 쓴다. 실패 가능성이 반환 타입에 드러나고, 처리하지 않으면 값을 꺼낼 수 없다.
- `?`는 `Err`/`None`이면 즉시 반환하고, 그 전에 `From::from`으로 에러를 변환한다. 에러 변환 규칙을 `From`으로 정의해 두면 전파 코드가 한 글자로 줄어든다.
- `thiserror`는 **내가 정의하는 에러 타입**의 반복 구현을 줄이고, `anyhow`는 **애플리케이션 최상위**에서 어떤 에러든 맥락과 함께 전파한다.
- `panic!`은 버그와 복구 불가 상태용이다. 예상 가능한 실패는 `Result`로 다룬다.
- 스레드에 넘기는 클로저는 `move`로 소유권을 옮긴다. `Send`/`Sync`가 "스레드 사이로 넘겨도 되는가"를 컴파일러가 검사하게 해 주며, `Rc`는 비원자적 카운트 때문에 `Send`가 아니다.
- 공유 상태는 `Arc<Mutex<T>>`, 메시지 전달은 `mpsc` 채널. 데이터 레이스는 컴파일 단계에서 막히지만 데드락과 논리적 경쟁 조건은 여전히 설계의 몫이다.

이 시리즈의 다른 글로 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/)과 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/)가 있다. 시리즈 후반부로 [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/), [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/), [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)가 이어진다. 이어서 [모듈과 Cargo](/2026/12/14/rust-modules-cargo/), [테스트와 벤치마크](/2026/12/14/rust-testing-benchmarks/), [관측성과 배포](/2026/12/14/rust-observability-deployment/)에서 프로젝트 구성부터 운영까지 다룬다.

## 참고 자료

- [The Rust Programming Language, 9장 Error Handling](https://doc.rust-lang.org/book/ch09-00-error-handling.html)
- [The Rust Programming Language, 16장 Fearless Concurrency](https://doc.rust-lang.org/book/ch16-00-concurrency.html)
- [The Rustonomicon, Send and Sync](https://doc.rust-lang.org/nomicon/send-and-sync.html)
- [thiserror 문서](https://docs.rs/thiserror)
- [anyhow 문서](https://docs.rs/anyhow)
- [Tokio 튜토리얼](https://tokio.rs/tokio/tutorial)
