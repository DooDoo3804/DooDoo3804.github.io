---
title: "Rust 이터레이터와 클로저: 캡처 방식, Fn 트레이트, 그리고 지연 평가"
subtitle: "클로저가 값을 잡는 세 가지 방법, Fn/FnMut/FnOnce 추론, Iterator 어댑터와 소비자, Java Stream·Kotlin Sequence와 비교"
layout: post
date: "2026-12-07"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, closure, iterator, fn, fnmut, fnonce, move, impl trait, into_iter, collect, fold, lazy, zero-cost abstraction, java stream, kotlin sequence"
description: "Java/Kotlin 개발자를 위한 Rust 클로저와 이터레이터 심화. 캡처 방식과 Fn/FnMut/FnOnce 추론, 클로저 반환(impl Fn과 Box<dyn Fn>), iter/iter_mut/into_iter와 for 루프의 전개, 지연 어댑터와 소비자, 직접 만드는 Iterator, 제로 코스트 주장의 근거, Java Stream·Kotlin Sequence 비교를 실행한 예제로 설명합니다."
series: "Rust 마스터"
series_order: 4
tags:
  - Rust
  - Iterator
  - Closure
  - Java
categories:
  - rust
---

## 들어가며

Java의 `orders.stream().filter(...).map(...).collect(toList())`와 Rust의 `orders.iter().filter(...).map(...).collect::<Vec<_>>()`는 겉모습이 거의 같다. 아래에서 일어나는 일은 다르다. Rust에서는 람다가 바깥 변수를 **어떻게** 잡는지가 타입에 드러나고, 파이프라인 전체가 하나의 구체 타입으로 컴파일되며, 순회 중에 컬렉션을 수정하는 코드는 컴파일되지 않는다.

이 글은 앞부분에서 클로저를, 뒷부분에서 이터레이터를 다룬다. `Iterator`를 구현하는 기본 모양은 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#6-자주-쓰는-표준-트레이트)에서, 스레드에 넘기는 `move` 클로저는 [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#5-스레드와-move-클로저)에서 다룬 내용이라 반복하지 않는다.

**실행 환경:** `rustc 1.98.1`, edition 2024, aarch64-apple-darwin. 외부 크레이트는 쓰지 않았다. 모든 예제는 Cargo 프로젝트에서 `cargo run`으로 실행했고 `cargo clippy` 경고가 없는 것을 확인했다. 에러 예제는 `rustc --edition 2024`로 컴파일한 출력이며, 길면 핵심 줄만 남기고 생략한 곳을 `(중략)`으로 표시했다(맨 끝의 `aborting due to` 줄도 생략). 출력의 로컬 경로는 가렸다.

---

## 1. 클로저가 바깥 값을 잡는 세 가지 방법

Java 람다는 effectively final인 지역 변수만 캡처한다. Kotlin은 `var`도 캡처해 바꿀 수 있는데, 컴파일러가 그 변수를 `Ref.IntRef` 같은 힙 객체로 감싼다. Rust 클로저는 **본문이 그 값으로 무엇을 하는지 보고** 컴파일러가 가장 약한 캡처 방식을 고른다.

| 본문이 하는 일 | 캡처 방식 | 바깥 변수 |
|---------------|-----------|-----------|
| 읽기만 한다 | `&T` | 계속 읽을 수 있다 |
| 값을 바꾼다 | `&mut T` | 클로저를 마지막으로 쓸 때까지 접근 불가 |
| 값을 소비한다 | `T` (move) | 더 이상 쓸 수 없다 |

```rust
fn main() {
    // 1) 불변 참조로 캡처: 읽기만 한다
    let prefix = String::from("[audit]");
    let log = |msg: &str| println!("{prefix} {msg}");
    log("login");
    log("logout");
    println!("prefix still usable: {prefix}");

    // 2) 가변 참조로 캡처: 바깥 변수를 바꾼다
    let mut retries = 0;
    let mut retry = || {
        retries += 1;
        println!("retry #{retries}");
    };
    retry();
    retry();
    // retry가 살아 있는 동안에는 retries를 읽을 수 없다. 마지막 호출 이후에는 다시 쓸 수 있다
    println!("total retries = {retries}");

    // 3) 값으로 캡처(move): 본문이 값을 소비한다
    let payload = vec![1u8, 2, 3];
    let send = || {
        let owned = payload; // payload의 소유권을 클로저 안에서 가져간다
        println!("sent {} bytes", owned.len());
    };
    send();
    // println!("{payload:?}"); // E0382: payload는 이미 클로저로 옮겨 갔다
}
```

```text
[audit] login
[audit] logout
prefix still usable: [audit]
retry #1
retry #2
total retries = 2
sent 3 bytes
```

[소유권과 빌림](/2026/12/07/rust-ownership-borrowing/#51-빌림-규칙-aliasing-xor-mutation)에서 다룬 빌림 규칙이 그대로 적용된다. 두 `retry()` 호출 사이에 `println!("{retries}")`를 넣으면 E0502가 난다. 값을 바꾸는 클로저는 호출할 때마다 자신을 가변으로 빌리므로 `let mut retry`처럼 `mut`이 필요하고, 빼면 E0596이 난다.

edition 2021부터는 구조체 전체가 아니라 **본문이 실제로 쓰는 필드만** 캡처한다(disjoint capture). `|| user.name.len()`은 `user.name`만 빌린다.

---

## 2. Fn, FnMut, FnOnce

클로저를 받는 함수는 세 트레이트 중 하나로 바운드를 건다. 차이는 **호출할 때 클로저 자신을 어떻게 받는가**다.

| 트레이트 | 호출(개념) | 호출 횟수 | 이렇게 되는 클로저 |
|---------|-----------|----------|-------------------|
| `Fn` | `call(&self)` | 여러 번 | 캡처한 값을 읽기만 함 |
| `FnMut` | `call_mut(&mut self)` | 여러 번 | 캡처한 값을 바꿈 |
| `FnOnce` | `call_once(self)` | 한 번 | 캡처한 값을 밖으로 옮김 |

표준 라이브러리 정의가 `trait FnMut: FnOnce`, `trait Fn: FnMut`이므로 **모든 클로저는 `FnOnce`**이고, `Fn` 클로저는 `FnMut`·`FnOnce` 자리에도 넘길 수 있다.

```rust
fn call_fn<F: Fn() -> String>(f: F) -> String {
    format!("{} / {}", f(), f()) // 여러 번, &self로 호출
}

fn call_fn_mut<F: FnMut() -> u32>(mut f: F) -> u32 {
    f();
    f() // 여러 번, &mut self로 호출
}

fn call_fn_once<T, F: FnOnce() -> T>(f: F) -> T {
    f() // 단 한 번, self를 소비하며 호출
}

fn main() {
    let name = String::from("orders");
    let greet = || format!("hello {name}"); // 읽기만 → Fn
    println!("{}", call_fn(greet));

    let mut count = 0;
    let tick = || {
        count += 1; // 바깥 값을 바꿈 → FnMut
        count
    };
    println!("ticks = {}", call_fn_mut(tick));

    let lines = vec![String::from("a"), String::from("b")];
    let take_all = || lines; // 캡처한 값을 밖으로 내보냄 → FnOnce
    println!("{:?}", call_fn_once(take_all));

    // Fn은 FnMut이자 FnOnce이기도 하다: 더 엄격한 곳에 넘길 수 있다
    let id = 7;
    let get = || id; // &i32만 캡처하므로 클로저 자체가 Copy다. 그래서 두 번 넘길 수 있다
    println!("{} {}", call_fn_mut(get), call_fn_once(get));

    // move는 '어떻게 캡처하는가'일 뿐, Fn 여부와는 별개다
    let tag = String::from("v2");
    let show = move || format!("tag={tag}"); // tag를 소유하지만 읽기만 → 여전히 Fn
    println!("{}", call_fn(show));
}
```

```text
hello orders / hello orders
ticks = 2
["a", "b"]
7 7
tag=v2 / tag=v2
```

마지막 예제가 핵심이다. **`move`는 캡처 방식만 바꾸고, 어느 `Fn` 트레이트를 구현하는지는 바꾸지 않는다.** `show`는 `tag`를 소유하지만 읽기만 하므로 `Fn`이다.

Java/Kotlin에서는 람다의 타입을 대상 함수형 인터페이스(`Function<T,R>`, `Supplier<T>`)가 정하고, "한 번만 호출 가능"이나 "호출하면 상태가 바뀜"을 타입 시스템으로는 표현할 수 없다. Rust는 그것을 `FnOnce`, `FnMut`으로 적고 컴파일러가 검사한다.

---

## 3. 클로저의 타입은 하나뿐인 익명 타입이다

클로저는 컴파일러가 만드는 **이름 없는 구조체**다. 캡처한 값이 필드, 본문이 `Fn*` 메서드 구현이 된다. 그래서 본문이 같아도 두 클로저의 타입은 다르다.

```text
error[E0308]: `if` and `else` have incompatible types
 --> e0308_closure.rs:7:9
(중략)
7 | |         |id: u32| format!("{prefix} #{id}")
  | |         ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^ expected closure, found a different closure
(중략)
  = note: expected closure `{closure@e0308_closure.rs:5:9: 5:18}`
             found closure `{closure@e0308_closure.rs:7:9: 7:18}`
  = note: no two closures, even if identical, have the same type
  = help: consider boxing your closure and/or using it as a trait object
```

반대로 **아무것도 캡처하지 않는 클로저**는 함수 포인터 `fn(u32) -> String`으로 강제 변환될 수 있다. 두 클로저 모두 캡처가 없으면(`{prefix}` 대신 고정 문자열) 공통 타입으로 맞춰져 컴파일된다. 크기는 캡처한 값만큼이다. `std::mem::size_of_val`로 재 보면 캡처 없는 클로저는 0바이트, `i32` 하나를 `move`로 잡은 클로저는 4바이트였다. 따로 힙에 할당되지 않는 보통의 값이다.

---

## 4. 클로저 반환하기: impl Fn과 Box\<dyn Fn\>

타입 이름을 적을 수 없으니 두 방법 중 하나를 쓴다.

```rust
// impl Fn: 구체 타입 하나를 숨겨서 반환. 힙 할당도, 간접 호출도 없다
fn make_adder(n: i32) -> impl Fn(i32) -> i32 {
    move |x| x + n
}

// 분기마다 다른 클로저를 반환하려면 타입을 하나로 지워야 한다
type Pricing = Box<dyn Fn(u32) -> u32>;

fn make_discount(policy: &str) -> Pricing {
    match policy {
        "none" => Box::new(|price| price),
        "rate" => {
            let pct = 10;
            Box::new(move |price| price * (100 - pct) / 100)
        }
        _ => {
            let off = 3_000;
            Box::new(move |price| price.saturating_sub(off))
        }
    }
}

fn main() {
    let add5 = make_adder(5);
    println!("add5(10) = {}", add5(10));

    let policies: Vec<(&str, Pricing)> = ["none", "rate", "coupon"]
        .into_iter()
        .map(|p| (p, make_discount(p)))
        .collect();
    for (name, f) in &policies {
        println!("{name:>6}: 20000 -> {}", f(20_000));
    }
}
```

```text
add5(10) = 15
  none: 20000 -> 20000
  rate: 20000 -> 18000
coupon: 20000 -> 17000
```

| | `impl Fn` | `Box<dyn Fn>` |
|---|---|---|
| 의미 | 어떤 **한 가지** 구체 클로저 타입 | `Fn`을 구현한 **무엇이든**, 힙에 담아서 |
| 분기마다 다른 클로저 | 불가 (3장의 E0308) | 가능 |
| 비용 | 할당 없음, 정적 호출 | 힙 할당, vtable 간접 호출 |

정적·동적 디스패치의 차이는 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#52-monomorphization-vs-dyn-trait-vs-타입-소거)에서 다룬 그대로다. Java에서 `Map<String, Function<Integer, Integer>>`로 전략을 고르던 자리가 `Box<dyn Fn>` 자리다.

`make_adder`에서 `move`를 빼면 E0373이 난다.

```text
error[E0373]: closure may outlive the current function, but it borrows `n`, which is owned by the current function
 --> e0373_return.rs:2:5
(중략)
note: closure is returned here
(중략)
help: to force the closure to take ownership of `n` (and any other referenced variables), use the `move` keyword
```

[에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#5-스레드와-move-클로저)에서 다룬 E0373은 클로저가 다른 스레드로 넘어간 경우였고, 여기서는 함수 밖으로 반환된 경우다(`closure is returned here`). `n`은 함수가 끝나면 사라지므로 `move`로 값을 클로저 안에 넣어야 한다.

---

## 5. 클로저 컴파일 에러 읽기

메시지는 길지만 구조는 같다. "**받는 쪽은 X를 요구하는데, 이 클로저는 Y밖에 안 된다.**"

```rust
// e0507.rs
fn retry<F: FnMut() -> Vec<String>>(mut f: F) {
    f();
    f();
}

fn main() {
    let lines = vec![String::from("a")];
    retry(|| lines);
}

// e0525.rs
fn run_twice<F: Fn()>(f: F) {
    f();
    f();
}

fn main() {
    let report = String::from("daily report");
    let send = move || drop(report);
    run_twice(send);
}

// fnonce_twice.rs
fn main() {
    let token = String::from("one-time-token");
    let consume = move || {
        let t = token; // 캡처한 값을 클로저 밖으로 옮긴다 → FnOnce
        println!("used {t}");
    };
    consume();
    consume();
}
```

```text
$ rustc --edition 2024 e0507.rs
error[E0507]: cannot move out of `lines`, a captured variable in an `FnMut` closure
 --> e0507.rs:8:14
(중략)
8 |     retry(|| lines);
  |           -- ^^^^^ move occurs because `lines` has type `Vec<String>`, which does not implement the `Copy` trait
(중략)
help: `Fn` and `FnMut` closures require captured values to be able to be consumed multiple times, but `FnOnce` closures may consume them only once

$ rustc --edition 2024 e0525.rs
error[E0525]: expected a closure that implements the `Fn` trait, but this closure only implements `FnOnce`
 --> e0525.rs:8:16
(중략)
8 |     let send = move || drop(report);
  |                ^^^^^^^      ------ closure is `FnOnce` because it moves the variable `report` out of its environment

$ rustc --edition 2024 fnonce_twice.rs
error[E0382]: use of moved value: `consume`
 --> fnonce_twice.rs:8:5
(중략)
note: closure cannot be invoked more than once because it moves the variable `token` out of its environment
```

- **E0507:** `retry`는 `FnMut`을 요구하는데 `|| lines`는 호출할 때마다 `lines`를 밖으로 옮기려 한다. 두 번째 호출에는 옮길 값이 없다. `lines.clone()`을 반환하거나, 정말 한 번만 부른다면 바운드를 `FnOnce`로 바꾼다.
- **E0525:** 원인은 같고, 클로저를 먼저 만들어 둔 뒤 넘겼기 때문에 "이 클로저는 `FnOnce`"라고 종류를 지적한다.
- **E0382:** `FnOnce`의 호출은 `call_once(self)`라 클로저 자체가 move된다. [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/#32-e0382-옮겨-간-값을-다시-쓰면)에서 다룬 "옮겨 간 값을 다시 씀"이다. Java에서 "이 콜백은 한 번만"을 지키려면 런타임 플래그가 필요하지만, Rust에서는 두 번째 호출이 컴파일되지 않는다.

---

## 6. Iterator와 for 루프

`Iterator`의 필수 메서드는 `fn next(&mut self) -> Option<Self::Item>` 하나다. `map`, `filter`, `collect` 등 나머지는 모두 `next()`를 이용한 기본 구현이다. Java의 `hasNext()`/`next()` 두 메서드를 `Option` 하나로 합쳤으니, `hasNext()` 없이 `next()`를 불러 `NoSuchElementException`이 나는 실수가 구조적으로 없다. `&mut self`인 것은 이터레이터가 "어디까지 읽었는가"라는 상태를 가진 값이기 때문이다.

같은 `Vec`에서 이터레이터를 만드는 방법은 세 가지다.

| 메서드 | 내주는 원소 | 원래 컬렉션 | for 루프 축약 |
|--------|-----------|-------------|---------------|
| `iter()` | `&T` | 그대로 | `for x in &v` |
| `iter_mut()` | `&mut T` | 제자리 수정 | `for x in &mut v` |
| `into_iter()` | `T` | **소비됨**(move) | `for x in v` |

`for` 루프는 언제나 `IntoIterator::into_iter(표현식)`을 부른 뒤 `next()`가 `None`을 낼 때까지 반복한다. `&Vec<T>`, `&mut Vec<T>`, `Vec<T>` 각각에 `IntoIterator`가 구현되어 있어서 `&`를 붙이느냐에 따라 위 세 동작이 갈린다.

```rust
#[allow(clippy::while_let_loop)] // for 루프의 전개 모양을 보여 주려고 일부러 풀어 쓴 코드
fn main() {
    let mut names = vec![String::from("kim"), String::from("lee")];

    // iter(): &String을 내준다. names는 그대로
    for n in names.iter() {
        print!("{} ", n.len());
    }
    println!();

    // iter_mut(): &mut String을 내준다. 제자리에서 수정
    for n in names.iter_mut() {
        n.make_ascii_uppercase();
    }

    // `for n in &names { print!("{n} ") }`를 컴파일러가 전개한 모양 (개념상 동일)
    let mut iter = IntoIterator::into_iter(&names);
    loop {
        match iter.next() {
            Some(n) => print!("{n} "),
            None => break,
        }
    }
    println!();

    // into_iter(): String 자체를 내준다. names는 소비된다
    let owned: Vec<String> = names.into_iter().map(|n| n + "!").collect();
    println!("{owned:?}");
    // println!("{names:?}"); // E0382: names는 into_iter()로 move되었다
}
```

```text
3 3 
KIM LEE 
["KIM!", "LEE!"]
```

가운데 `loop`/`match`가 Rust Reference에 나오는 `for` 루프 전개를 단순화한 것이다(그대로 쓰면 clippy가 `while let`으로 쓰라고 경고하므로 `#[allow]`를 붙였다). `for x in v` 뒤에 `v`를 못 쓰는 이유도 여기서 보인다. `into_iter(v)`가 `v`를 값으로 가져간다.

---

## 7. 지연 어댑터: 소비하기 전에는 아무 일도 없다

`map`, `filter`, `take` 같은 **어댑터**는 새 이터레이터를 돌려줄 뿐 순회하지 않는다. 순회는 `collect`, `sum`, `for` 같은 **소비자**가 `next()`를 부를 때 일어난다.

```rust
fn main() {
    let ids = [1, 2, 3, 4, 5, 6];

    // 어댑터만 연결하면 아무 일도 일어나지 않는다
    let pipeline = ids
        .iter()
        .map(|id| {
            println!("  map({id})");
            id * 10
        })
        .filter(|x| {
            println!("  filter({x})");
            x % 20 == 0
        })
        .take(2);
    println!("pipeline 생성 완료, 아직 실행 전");

    // 소비자를 부르는 순간 원소 하나씩 끝까지 흘러간다
    let result: Vec<i32> = pipeline.collect();
    println!("result = {result:?}");
}
```

```text
pipeline 생성 완료, 아직 실행 전
  map(1)
  filter(10)
  map(2)
  filter(20)
  map(3)
  filter(30)
  map(4)
  filter(40)
result = [20, 40]
```

- 파이프라인을 만든 시점에는 클로저가 한 번도 실행되지 않았다.
- 원소가 **하나씩 끝까지** 흘러간다. `map`을 전부 적용한 중간 컬렉션을 만들지 않는다.
- `take(2)`가 차자 멈춰서 `5`, `6`은 `map`조차 거치지 않았다.

Java Stream과 Kotlin Sequence도 이 순서로 평가한다. Kotlin의 `list.map { }.filter { }`는 단계마다 리스트를 새로 만드는 즉시 평가다. 어댑터만 만들고 버리면 컴파일러가 `note: iterators are lazy and do nothing unless consumed` 경고를 낸다. 부수 효과가 목적이면 `for_each`나 `for`를 쓴다.

```rust
fn main() {
    let users = ["kim", "lee", "park"];
    let scores = [90, 72, 85];

    // zip + enumerate: 두 시퀀스를 짝 짓고 인덱스를 붙인다
    for (i, (u, s)) in users.iter().zip(scores.iter()).enumerate() {
        println!("{i}: {u} = {s}");
    }

    // flat_map: 원소 하나를 여러 개로 펼친다 (Java의 flatMap)
    let orders = [vec!["A-1", "A-2"], vec![], vec!["C-1"]];
    let all: Vec<&str> = orders.iter().flat_map(|o| o.iter().copied()).collect();
    println!("flat_map: {all:?}");

    // scan: 상태를 들고 가며 중간 결과를 내보낸다 (누적 합)
    let deposits = [100, -30, 50, -200, 10];
    let balances: Vec<i32> = deposits
        .iter()
        .scan(0, |bal, d| {
            *bal += d;
            Some(*bal)
        })
        .collect();
    println!("scan: {balances:?}");

    // 무한 이터레이터도 take로 끊으면 된다
    let backoff: Vec<u64> = (0..).map(|n| 100 * 2u64.pow(n)).take(5).collect();
    println!("backoff ms: {backoff:?}");
}
```

```text
0: kim = 90
1: lee = 72
2: park = 85
flat_map: ["A-1", "A-2", "C-1"]
scan: [100, 70, 120, -80, -70]
backoff ms: [100, 200, 400, 800, 1600]
```

| Rust | Java Stream | Kotlin |
|------|-------------|--------|
| `map`, `filter`, `flat_map` | `map`, `filter`, `flatMap` | 같음 |
| `take` / `skip` | `limit` / `skip` | `take` / `drop` |
| `enumerate` | 없음 | `withIndex` |
| `zip` | 없음 | `zip` |
| `scan` (`None`이면 중단) | 없음 | `runningFold` / `scan` |

`(0..)`은 끝없는 범위지만 지연 평가라 `take(5)`에서 멈춘다. 재시도 백오프처럼 규칙만 있고 개수는 쓰는 쪽이 정하는 수열에 쓸 만하다.

---

## 8. 소비자: collect, sum, fold, any/all, find

```rust
use std::collections::{BTreeMap, HashSet};

struct Order {
    user: &'static str,
    amount: u32,
}

fn main() {
    let orders = [
        Order { user: "kim", amount: 12_000 },
        Order { user: "lee", amount: 3_500 },
        Order { user: "kim", amount: 48_000 },
    ];

    // 무엇으로 모을지는 대상 타입이 정한다: 변수 타입 주석 또는 turbofish
    let amounts: Vec<u32> = orders.iter().map(|o| o.amount).collect();
    let users = orders.iter().map(|o| o.user).collect::<HashSet<_>>();
    println!("amounts={amounts:?} users={}", users.len());

    // sum은 결과 타입을 알려 줘야 한다. fold는 초기값과 누적 함수로 접는다
    let total: u32 = orders.iter().map(|o| o.amount).sum();
    let per_user = orders.iter().fold(BTreeMap::new(), |mut acc, o| {
        *acc.entry(o.user).or_insert(0u32) += o.amount;
        acc
    });
    println!("total={total} per_user={per_user:?}");

    // any / all / find: 답이 나오면 그 자리에서 멈춘다
    let has_big = orders.iter().any(|o| o.amount > 40_000);
    let all_paid = orders.iter().all(|o| o.amount > 0);
    let first_small = orders.iter().find(|o| o.amount < 5_000).map(|o| o.user);
    println!("has_big={has_big} all_paid={all_paid} first_small={first_small:?}");

    // Result<Vec<_>, _>로 collect: 첫 Err에서 멈추고 그 Err를 돌려준다
    let ok: Result<Vec<u16>, _> = ["80", "443"].iter().map(|s| s.parse::<u16>()).collect();
    let bad: Result<Vec<u16>, _> = ["80", "http", "443"].iter().map(|s| s.parse::<u16>()).collect();
    println!("ok={ok:?} bad={bad:?}");
}
```

```text
amounts=[12000, 3500, 48000] users=2
total=63500 per_user={"kim": 60000, "lee": 3500}
has_big=true all_paid=true first_small=Some("lee")
ok=Ok([80, 443]) bad=Err(ParseIntError { kind: InvalidDigit })
```

- **`collect`**의 시그니처는 `fn collect<B: FromIterator<Self::Item>>(self) -> B`다. 무엇으로 모을지는 **반환 타입**이 정하므로 변수에 타입을 적거나 turbofish(`::<>`)로 알려 준다. Java의 `Collectors.toList()`, `toSet()`이 하는 일을 대상 타입의 `FromIterator` 구현이 한다.
- **`Result<Vec<T>, E>`로 collect**하면 모두 `Ok`일 때 `Ok(Vec)`, 하나라도 `Err`면 첫 `Err`에서 멈춘다. Stream 람다 안의 checked exception 문제를 타입 하나로 푼다. [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#1-option과-result-실패를-반환-타입에-적는다)에서 다룬 `Result`가 여기서 맞물린다.
- **`fold`**는 누적 타입이 원소 타입과 달라도 된다. Java로는 같으면 `reduce(identity, accumulator)`, 다르면 `reduce(identity, accumulator, combiner)`다. `BTreeMap`을 누적값으로 넘기면 `groupingBy` + `summingInt` 같은 집계가 된다.
- **`any`, `all`, `find`**는 답이 정해지면 멈춘다(short-circuit).

`sum`도 결과 타입이 제네릭(`fn sum<S: Sum<Self::Item>>(self) -> S`)이라 타입을 적지 않으면 추론하지 못한다.

```text
error[E0283]: type annotations needed
    --> sum_infer.rs:3:9
(중략)
   3 |     let total = amounts.iter().sum();
     |         ^^^^^                  --- type must be known at this point
(중략)
     = note: the type must implement `Sum<&u32>`
(중략)
help: consider giving `total` an explicit type
```

---

## 9. 직접 만드는 Iterator와 IntoIterator

[라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#6-자주-쓰는-표준-트레이트)에서 다룬 `Countdown`처럼 `next()`만 구현하면 어댑터를 모두 얻는다. 여기서는 offset 페이지네이션의 `(offset, limit)` 쌍을 내주는 이터레이터에 `size_hint`를 더하고, 내 컬렉션을 `for`에 쓰도록 `IntoIterator`를 구현한다.

```rust
/// offset 기반 페이지네이션: 전체 건수와 페이지 크기로 (offset, limit) 쌍을 만든다
struct Pages {
    total: u64,
    size: u64,
    offset: u64,
}

impl Pages {
    fn new(total: u64, size: u64) -> Self {
        assert!(size > 0, "page size must be positive");
        Pages { total, size, offset: 0 }
    }
}

impl Iterator for Pages {
    type Item = (u64, u64); // (offset, limit)

    fn next(&mut self) -> Option<Self::Item> {
        if self.offset >= self.total {
            return None;
        }
        let limit = self.size.min(self.total - self.offset);
        let page = (self.offset, limit);
        self.offset += limit;
        Some(page)
    }

    // 남은 개수를 정확히 알 수 있으면 알려 준다. collect가 Vec 용량을 미리 잡는 데 쓴다
    fn size_hint(&self) -> (usize, Option<usize>) {
        let left = (self.total - self.offset).div_ceil(self.size) as usize;
        (left, Some(left))
    }
}

/// 내 컬렉션 타입을 for 루프에 쓰려면 IntoIterator를 구현한다
struct Shards {
    names: Vec<String>,
}

impl<'a> IntoIterator for &'a Shards {
    type Item = &'a String;
    type IntoIter = std::slice::Iter<'a, String>;

    fn into_iter(self) -> Self::IntoIter {
        self.names.iter()
    }
}

fn main() {
    for (offset, limit) in Pages::new(23, 10) {
        println!("SELECT ... LIMIT {limit} OFFSET {offset}");
    }

    // next()만 구현했는데 표준 어댑터를 모두 쓸 수 있다
    let rows: u64 = Pages::new(23, 10).map(|(_, limit)| limit).sum();
    println!("rows = {rows}, pages = {}", Pages::new(23, 10).count());
    println!("size_hint = {:?}", Pages::new(23, 10).size_hint());

    let shards = Shards { names: vec!["shard-a".into(), "shard-b".into()] };
    for s in &shards {
        print!("{s} ");
    }
    println!("(still own {} shards)", shards.names.len());
}
```

```text
SELECT ... LIMIT 10 OFFSET 0
SELECT ... LIMIT 10 OFFSET 10
SELECT ... LIMIT 3 OFFSET 20
rows = 23, pages = 3
size_hint = (3, Some(3))
shard-a shard-b (still own 2 shards)
```

- `size_hint`는 남은 원소 수의 (하한, 상한)이다. 기본값은 `(0, None)`이고, 정확히 알려 주면 `collect`가 `Vec` 용량을 미리 잡는 데 참고한다. 모르면 구현하지 않는다.
- `impl IntoIterator for &Shards`는 내부 `Vec`의 이터레이터 타입을 `IntoIter`로 그대로 적어 위임했다. Java에서 같은 것을 Stream으로 쓰려면 `Spliterators`와 `StreamSupport`를 거쳐야 한다.

---

## 10. 순회 중 수정은 컴파일되지 않는다

Java에서 `ArrayList`를 for-each로 돌며 `add`하면 `ConcurrentModificationException`이 난다. 이 검사는 런타임에, 문서 표현대로 최선 노력(best-effort)으로만 이뤄진다. Rust에서는 컴파일되지 않는다.

```text
error[E0502]: cannot borrow `queue` as mutable because it is also borrowed as immutable
 --> mutate_while_iter.rs:5:13
  |
3 |     for job in &queue {
  |                ------
  |                |
  |                immutable borrow occurs here
  |                immutable borrow later used here
4 |         if *job == 2 {
5 |             queue.push(99);
  |             ^^^^^^^^^^^^^^ mutable borrow occurs here
```

`for job in &queue`의 불변 빌림이 루프 끝까지 이어지는데 `push`가 `&mut queue`를 요구하므로 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/#62-e0502-읽는-중에-바꾸기)에서 다룬 E0502가 난다. `push`는 버퍼를 재할당할 수 있으므로, 통과했다면 이터레이터가 해제된 메모리를 가리킬 수 있었다. **iterator invalidation**을 빌림 규칙이 막는다.

| 하고 싶은 일 | Rust | Java |
|-------------|------|------|
| 조건에 맞는 원소 지우기 | `retain` | `removeIf` |
| 순회하며 추가 | 먼저 `collect`, 끝난 뒤 `extend` | 별도 리스트에 모아 `addAll` |
| 제자리 수정 | `iter_mut()` | `replaceAll` |
| 꺼내면서 순회 | `drain(..)` | `Iterator.remove()` |

---

## 11. "제로 코스트"는 무엇을 뜻하나

zero-cost abstraction은 "추상화를 써도 같은 일을 손으로 짠 코드보다 느려지지 않는다"는 뜻이다. 근거는 두 가지다.

1. **monomorphization.** `xs.iter().filter(f).map(g)`의 타입은 `Map<Filter<slice::Iter<u32>, F>, G>`이고 `F`, `G`는 각 클로저의 고유 타입이다(3장). `next()`와 클로저 호출이 모두 컴파일 시점에 정해진 정적 호출이다.
2. **인라이닝.** 정적 호출이므로 최적화 단계에서 한 함수 안으로 펼쳐질 수 있고, 펼쳐지면 손으로 쓴 루프와 구분되지 않는다.

같은 계산을 두 방식으로 쓰고 `#[inline(never)]`로 별도 함수로 남겨 어셈블리를 비교했다.

```rust
#[inline(never)]
pub fn sum_even_squares_iter(xs: &[u32]) -> u32 {
    xs.iter().filter(|&&x| x.is_multiple_of(2)).map(|&x| x.wrapping_mul(x)).fold(0u32, |a, b| a.wrapping_add(b))
}

#[inline(never)]
pub fn sum_even_squares_loop(xs: &[u32]) -> u32 {
    let mut acc = 0u32;
    let mut i = 0;
    while i < xs.len() {
        let x = xs[i];
        if x.is_multiple_of(2) {
            acc = acc.wrapping_add(x.wrapping_mul(x));
        }
        i += 1;
    }
    acc
}

fn main() {
    let xs: Vec<u32> = (1..=10).collect();
    println!("{} {}", sum_even_squares_iter(&xs), sum_even_squares_loop(&xs));
}
```

`cargo run`의 출력은 `220 220`이다. `cargo rustc --release --bin z1_zero_cost -- --emit asm`으로 뽑은 aarch64 어셈블리에서 두 함수는 **모두 95줄**이었다. 레이블 번호를 정규화해 diff하면 맨 앞 세 줄만 달랐고(`cmp x1, #4`/`b.hs`와 `cmp x1, #3`/`b.hi`, 즉 같은 조건 `len >= 4`, 그리고 `mov` 두 줄의 순서), 본체는 같았다. 16개씩 처리하는 SIMD 루프, 4개씩 처리하는 루프, 하나씩 처리하는 꼬리 루프 세 단계다. 이터레이터 쪽 꼬리 루프는 다음과 같다(`;` 뒤 주석은 내가 붙였다).

```text
LBB4_14:
	ldr	w11, [x9], #4        ; x = xs[i]
	mul	w12, w11, w11        ; x * x
	tst	w11, #0x1            ; x가 홀수인가
	csel	w11, w12, wzr, eq    ; 짝수면 x*x, 아니면 0 (분기 없음)
	add	w8, w11, w8          ; acc += ...
	subs	x10, x10, #1
	b.ne	LBB4_14
```

`filter`와 `map`의 클로저도, `Filter::next()` 호출도 흔적이 없다. 이 결과를 읽을 때 지켜야 할 선이 있다.

- **이 예제, rustc 1.98.1(LLVM 22), aarch64, release 프로필**에서의 관찰이다. 언어가 보장하는 성질이 아니라 최적화의 결과이고, 파이프라인이 복잡하면 인라이닝 판단이 달라질 수 있다.
- **debug 빌드**에서는 이터레이터 함수가 `iter`·`filter`·`map`을 차례로 부른 뒤 `Map::fold`를 호출하는 함수였다(`Map::fold`가 다시 `Filter::fold`를 부른다). 최적화 없이는 추상화 비용이 남는다.
- 실행 시간은 재지 않았다. 같은 기계어가 나왔다는 것까지가 이 실험의 범위다.

JVM도 JIT가 Stream 파이프라인을 인라이닝할 수 있지만, 실행 중 프로파일을 보고 결정하므로 워밍업 전후로 결과가 달라질 수 있다. Rust는 빌드할 때 한 번 정해진다.

---

## 12. Java Stream, Kotlin Sequence와 나란히 보기

| 관점 | Rust `Iterator` | Java `Stream` | Kotlin `Sequence` |
|------|----------------|---------------|-------------------|
| 평가 | 지연, 원소 단위 | 지연, 원소 단위 | 지연, 원소 단위 |
| 재사용 | 소비자가 `self`를 가져가므로 두 번째 사용은 **컴파일 에러**(E0382) | 두 번째 종단 연산에서 **런타임** `IllegalStateException` | 대부분 여러 번 순회 가능, `constrainOnce()` 등은 한 번만 |
| 기본형 원소 | monomorphization으로 박싱 없음 | `Stream<Integer>`는 박싱, `IntStream` 등으로 회피 | `Sequence<Int>`는 박싱 |
| 실패하는 변환 | `Result`로 `collect` | checked exception을 람다 밖으로 못 던짐 | 언체크 예외 |
| 병렬 | 표준에 없음, `rayon` 크레이트 | `parallel()` | 없음 |
| 순회 중 원본 수정 | 컴파일 에러 | non-interference 위반, 예외나 잘못된 결과 가능 | 컬렉션 구현에 따름 |

재사용 행의 Rust 쪽은 `let evens = ids.into_iter().filter(...)`를 두 번 `collect`해 보면 `error[E0382]: use of moved value: evens`와 함께 ``note: `collect` takes ownership of the receiver `self` ``가 나온다. 다시 돌리려면 이터레이터를 새로 만들거나 `clone()`한다.

---

## 정리

- 클로저는 본문이 하는 일에 따라 `&T`, `&mut T`, `T` 중 가장 약한 방식으로 캡처한다. `move`는 "값으로"를 강제할 뿐이다.
- `Fn`/`FnMut`/`FnOnce`는 호출할 때 클로저 자신을 `&self`/`&mut self`/`self`로 받는 차이이고, 본문이 캡처한 값으로 무엇을 하는지가 정한다.
- 클로저마다 고유한 익명 타입이다. 하나의 타입을 반환하면 `impl Fn`, 분기마다 다르면 `Box<dyn Fn>`.
- `for` 루프는 `IntoIterator::into_iter`를 부르고, `&v`/`&mut v`/`v`에 따라 `iter`/`iter_mut`/`into_iter`가 된다.
- 어댑터는 지연, 소비자가 원소를 하나씩 끝까지 끌어당긴다. `collect`와 `sum`은 결과 타입을 알려 줘야 한다.
- 순회 중 수정은 빌림 규칙에 걸려 컴파일되지 않는다. `retain`, `extend`, `iter_mut`, `drain`을 쓴다.
- "제로 코스트"는 손으로 쓴 루프와 같은 기계어가 나올 수 있다는 뜻이다. 이 글의 예제에서 release 빌드는 그랬고 debug 빌드는 아니었다.

이 시리즈의 다른 글로 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/), [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/), [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/), [async/await와 Tokio](/2026/12/07/rust-async-tokio/), [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/)가 있다. 시리즈 후반부로 [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/), [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/), [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)가 이어진다. 이어서 [모듈과 Cargo](/2026/12/14/rust-modules-cargo/), [테스트와 벤치마크](/2026/12/14/rust-testing-benchmarks/), [관측성과 배포](/2026/12/14/rust-observability-deployment/)에서 프로젝트 구성부터 운영까지 다룬다.

## 참고 자료

- [The Rust Programming Language, 13장 Functional Language Features: Iterators and Closures](https://doc.rust-lang.org/book/ch13-00-functional-features.html)
- [The Rust Reference, Closure expressions](https://doc.rust-lang.org/reference/expressions/closure-expr.html)
- [The Rust Reference, Iterator loops](https://doc.rust-lang.org/reference/expressions/loop-expr.html#iterator-loops)
- [`Iterator` 트레이트 문서](https://doc.rust-lang.org/std/iter/trait.Iterator.html)
- [Java `java.util.stream` 패키지 문서](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/stream/package-summary.html)
- [Kotlin Sequences](https://kotlinlang.org/docs/sequences.html)
