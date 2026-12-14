---
title: "Rust 소유권과 빌림: JVM GC와 무엇이 다른가"
subtitle: "move·copy·clone, drop, 빌림 규칙과 borrow checker 에러를 Java/Kotlin 코드와 나란히 읽기"
layout: post
date: "2026-12-07"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, ownership, borrowing, borrow checker, move, drop, raii, java, kotlin, gc"
description: "Java/Kotlin 백엔드 개발자를 위한 Rust 소유권 입문. 스택과 힙, move·copy·clone, drop과 RAII, 빌림 규칙(&, &mut), E0382·E0499·E0502 컴파일 에러, String과 &str, 슬라이스를 JVM GC 방식과 비교해 정리합니다."
series: "Rust 마스터"
series_order: 1
tags:
  - Rust
  - Ownership
  - Memory
  - Java
  - Kotlin
categories:
  - rust
---

## 들어가며

Java나 Kotlin으로 서버를 만들 때 메모리 해제를 직접 고민하는 일은 거의 없다. 객체를 `new`로 만들고, 다 쓰면 그냥 잊어버린다. 아무도 참조하지 않게 된 객체는 GC가 언젠가 수거한다. 대신 그 "언젠가"가 Stop-the-World 지연이나 OOM으로 돌아오기도 하고, 그때서야 [GC 종류와 튜닝](/2026/04/04/jvm-gc-tuning/)이나 [힙 덤프 분석](/2026/04/05/jvm-heap-dump-analysis/)을 들여다보게 된다.

Rust에는 GC가 없다. 그렇다고 C처럼 `free()`를 직접 부르지도 않는다. **컴파일러가 "이 값의 주인은 누구이고, 언제 사라지는가"를 코드에서 추론하고, 규칙을 어기는 코드는 아예 컴파일하지 않는다.** 이 규칙이 소유권(ownership)과 빌림(borrowing)이다.

이 글은 Rust를 처음 배우는 Java/Kotlin 백엔드 개발자를 위해 소유권 모델을 JVM 방식과 나란히 놓고 정리한다. 의도적으로 컴파일 에러를 내는 예제도 여럿 넣었다. Rust를 배울 때 가장 많이 보게 되는 것이 바로 이 에러 메시지이기 때문이다.

**실행 환경:** 모든 예제는 `rustc 1.98.1`, Rust **edition 2024**의 Cargo 프로젝트에서 `cargo run`으로 실행했다. 에러 예제는 `rustc --edition 2024 <파일>.rs`로 컴파일해서 나온 출력을 그대로 붙였다. 출력의 로컬 경로는 가렸고, panic 출력의 thread id는 실행할 때마다 바뀐다.

---

## 1. 스택과 힙: 출발점은 같다

JVM과 Rust 모두 스택과 힙을 쓴다. 차이는 **힙에 있는 데이터를 누가, 언제 정리하느냐**에 있다.

```java
// Java
void handle() {
    int count = 3;                       // 스택(지역 변수)
    String name = new String("order");   // name 참조는 스택, String 객체는 힙
}   // 메서드가 끝나도 힙의 String은 그대로. 도달 불가능해지면 GC가 나중에 수거
```

```rust
// Rust
fn handle() {
    let count: i32 = 3;                       // 스택
    let name: String = String::from("order"); // (포인터, 길이, 용량)은 스택, 문자 데이터는 힙
} // 스코프 끝: name의 주인이 사라지므로 이 시점에 힙 버퍼가 즉시 해제된다
```

Rust의 `String`은 스택에 세 개의 값(힙 버퍼를 가리키는 포인터, 현재 길이, 할당된 용량)을 두고, 실제 문자 데이터는 힙에 둔다.

```text
 스택 (name)                 힙
┌──────────┬─────────┐      ┌───┬───┬───┬───┬───┐
│ ptr      │ ───────────▶   │ o │ r │ d │ e │ r │
│ len      │ 5       │      └───┴───┴───┴───┴───┘
│ capacity │ 5       │
└──────────┴─────────┘
```

JVM에서는 "힙 객체가 언제 사라지는가"를 런타임의 GC가 도달 가능성(reachability)을 추적해서 결정한다. Rust에서는 컴파일 시점에 **소유자의 스코프**로 결정된다. 이 차이에서 나머지가 모두 나온다.

---

## 2. 소유권 규칙 세 가지

Rust 공식 문서(The Rust Programming Language)가 정리한 규칙은 단 세 줄이다.

1. Rust의 모든 값에는 **소유자(owner)** 가 있다.
2. 한 시점에 소유자는 **하나뿐**이다.
3. 소유자가 스코프를 벗어나면 값은 **drop**(해제)된다.

규칙 2가 Java 개발자에게 가장 낯설다. Java에서는 같은 객체를 가리키는 참조가 몇 개든 상관없고, 그 참조들은 모두 동등하다. Rust에서 "주인"은 언제나 하나다.

---

## 3. move, copy, clone

### 3.1 대입하면 소유권이 옮겨 간다 (move)

```rust
fn main() {
    // Copy: 스택에만 있는 고정 크기 값은 비트 복사된다
    let a: i32 = 42;
    let b = a;
    println!("a = {a}, b = {b}");

    // Move: 힙 버퍼를 소유한 String은 소유권이 옮겨 간다
    let s1 = String::from("hello");
    let s2 = s1;
    println!("s2 = {s2}");

    // Clone: 힙 데이터까지 명시적으로 깊은 복사
    let s3 = s2.clone();
    println!("s2 = {s2}, s3 = {s3}");
}
```

```text
a = 42, b = 42
s2 = hello
s2 = hello, s3 = hello
```

`let s2 = s1;`은 Java의 `String s2 = s1;`과 생김새가 같지만 의미가 다르다.

- **Java:** 참조 값이 복사된다. `s1`과 `s2`는 같은 힙 객체를 가리키고, 둘 다 계속 쓸 수 있다.
- **Rust:** 스택의 (ptr, len, capacity) 세 값이 `s2`로 옮겨지고, **`s1`은 더 이상 쓸 수 없는 상태**가 된다. 힙 데이터는 복사되지 않는다.

왜 `s1`을 무효로 만들까? 둘 다 유효하다면 스코프가 끝날 때 `s1`과 `s2`가 같은 힙 버퍼를 두 번 해제하게 된다(double free). GC가 없는 대신, "주인은 하나"라는 규칙으로 이 문제를 막는다.

### 3.2 E0382: 옮겨 간 값을 다시 쓰면

```rust
fn main() {
    let s1 = String::from("hello");
    let s2 = s1;
    println!("{s1}, {s2}");
}
```

```text
error[E0382]: borrow of moved value: `s1`
 --> e0382.rs:4:16
  |
2 |     let s1 = String::from("hello");
  |         -- move occurs because `s1` has type `String`, which does not implement the `Copy` trait
3 |     let s2 = s1;
  |              -- value moved here
4 |     println!("{s1}, {s2}");
  |                ^^ value borrowed here after move
  |
help: consider cloning the value if the performance cost is acceptable
  |
3 |     let s2 = s1.clone();
  |                ++++++++

error: aborting due to 1 previous error

For more information about this error, try `rustc --explain E0382`.
```

에러 메시지가 원인(`String`은 `Copy`가 아님), 이동 지점(3행), 사용 지점(4행), 해결책(`clone`)까지 모두 알려준다. Rust 컴파일러 에러는 대부분 이 정도로 친절하니, 처음에는 에러를 끝까지 읽는 습관을 들이는 것이 좋다.

함수에 값을 넘길 때도 똑같이 move가 일어난다. Java에서 메서드에 객체를 넘기는 것과 가장 크게 달라지는 지점이다.

```rust
fn send(msg: String) {
    println!("sent: {msg}");
}

fn main() {
    let msg = String::from("order created");
    send(msg);
    send(msg);
}
```

```text
error[E0382]: use of moved value: `msg`
 --> e0382_fn.rs:8:10
  |
6 |     let msg = String::from("order created");
  |         --- move occurs because `msg` has type `String`, which does not implement the `Copy` trait
7 |     send(msg);
  |          --- value moved here
8 |     send(msg);
  |          ^^^ value used here after move
  |
note: consider changing this parameter type in function `send` to borrow instead if owning the value isn't necessary
 --> e0382_fn.rs:1:14
  |
1 | fn send(msg: String) {
  |    ----      ^^^^^^ this parameter takes ownership of the value
  |    |
  |    in this function
help: consider cloning the value if the performance cost is acceptable
  |
7 |     send(msg.clone());
  |             ++++++++

error: aborting due to 1 previous error

For more information about this error, try `rustc --explain E0382`.
```

컴파일러가 제안하는 두 가지 해결책이 이 글의 나머지 내용이다. **값을 빌려주거나(`&String` / `&str`)**, **명시적으로 복제하거나(`clone`)**.

### 3.3 Copy 타입

`i32`처럼 비트 복사만으로 안전하게 복제할 수 있는(그래서 `Drop`을 구현하지 않는) 타입은 `Copy` 트레이트를 구현한다. 기준은 저장 위치가 아니라 "비트를 복사해도 소유권 문제가 생기지 않는가"다. `Copy` 타입은 대입하거나 함수에 넘겨도 move 대신 비트 복사가 일어나므로 원본을 계속 쓸 수 있다.

- 정수(`i32`, `u64` …), 부동소수점(`f64`), `bool`, `char`
- `Copy` 타입으로만 이루어진 튜플과 배열 (`(i32, bool)`, `[u8; 4]`)
- 공유 참조 `&T`

힙 버퍼를 소유하는 `String`, `Vec<T>`, `Box<T>`는 `Copy`가 될 수 없다. 사용자 정의 타입을 `Copy`로 만드는 방법은 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#6-자주-쓰는-표준-트레이트)의 표준 트레이트 절에서 다룬다.

### 3.4 세 가지 정리

| 동작 | Rust | Java/Kotlin에서 가장 가까운 것 | 비용 |
|------|------|-------------------------------|------|
| move | `let b = a;` (비 `Copy` 타입) | 없음. 참조 복사 후 원본을 쓰지 않기로 "약속"하는 것과 비슷하지만 컴파일러가 강제하지 않는다 | 스택 값 몇 개 복사 |
| copy | `let b = a;` (`Copy` 타입) | 기본형(`int`, `long`) 대입 | 스택 값 복사 |
| clone | `let b = a.clone();` | 직접 만든 깊은 복사(복사 생성자, Kotlin `data class`의 `copy()`는 얕은 복사라는 점에 주의) | 타입마다 다름. `String`/`Vec`은 힙 할당 + 데이터 복사, `Rc`/`Arc`는 참조 카운트 증가만 |

Rust에서는 **비쌀 수 있는 복사가 코드에 `.clone()`으로 드러난다.** 코드 리뷰에서 `clone()`이 많이 보이면 "소유권 설계를 다시 볼 곳"이라는 신호로 읽으면 된다.

---

## 4. drop과 RAII: 해제 시점이 코드에 보인다

소유자가 스코프를 벗어나면 Rust는 그 값의 `Drop::drop`을 호출한다. 해제 시점이 결정적(deterministic)이라는 뜻이다.

```rust
struct DbConnection {
    name: &'static str,
}

impl Drop for DbConnection {
    fn drop(&mut self) {
        println!("[drop] {} 연결 반납", self.name);
    }
}

fn main() {
    let _outer = DbConnection { name: "outer" };
    {
        let _inner = DbConnection { name: "inner" };
        println!("안쪽 스코프 끝");
    } // ← 여기서 inner가 drop된다
    let moved = DbConnection { name: "moved" };
    consume(moved);
    println!("main 끝");
} // ← 여기서 outer가 drop된다

fn consume(conn: DbConnection) {
    println!("consume: {} 받음", conn.name);
} // ← 소유권을 받은 함수가 끝날 때 drop
```

```text
안쪽 스코프 끝
[drop] inner 연결 반납
consume: moved 받음
[drop] moved 연결 반납
main 끝
[drop] outer 연결 반납
```

`moved`는 `consume`으로 소유권이 넘어갔기 때문에 `main`이 아니라 `consume`이 끝날 때 해제된다. 소유권을 따라가면 해제 시점을 정확히 예측할 수 있다.

이 패턴을 RAII(Resource Acquisition Is Initialization)라고 부른다. 메모리뿐 아니라 파일 핸들, 소켓, 락(`MutexGuard`), DB 커넥션 반납까지 같은 방식으로 처리한다.

Java/Kotlin에도 비슷한 장치가 있지만 **호출하는 쪽이 기억해서 써야 한다**는 점이 다르다.

```java
// Java: try-with-resources를 빠뜨리면 close()가 호출되지 않는다
try (Connection conn = dataSource.getConnection()) {
    // ...
} // 여기서 conn.close()
```

```kotlin
// Kotlin: use { } 역시 호출자가 감싸야 한다
dataSource.connection.use { conn ->
    // ...
}
```

`finalize()`나 `Cleaner`는 GC가 객체를 수거하는 시점에 의존하므로 실행 시점을 보장하지 않는다. Rust의 `Drop`은 스코프 끝에서 항상 실행된다. (예외: `std::mem::forget`, `Rc` 순환 참조처럼 값이 drop되지 않게 만드는 방법이 있고, `std::process::exit`로 프로세스를 끝내거나 `panic = "abort"` 설정에서 panic이 나면 남은 값의 `Drop`은 실행되지 않는다. Rust는 drop되지 않는 것을 메모리 안전성 위반으로 보지 않는다.)

---

## 5. 빌림(borrowing): 소유권을 넘기지 않고 쓰기

함수에 값을 넘길 때마다 소유권이 넘어간다면 불편하다. 그래서 **참조(reference)를 빌려준다.**

```rust
fn total_len(words: &[String]) -> usize {
    words.iter().map(|w| w.len()).sum()
}

fn add_suffix(words: &mut [String], suffix: &str) {
    for w in words.iter_mut() {
        w.push_str(suffix);
    }
}

fn main() {
    let mut words = vec![String::from("rust"), String::from("java")];

    let r1 = &words;
    let r2 = &words; // 불변 참조는 여러 개 동시에 가능
    println!("len = {}, {}", total_len(r1), r2.len());

    add_suffix(&mut words, "!"); // r1, r2는 이미 더 쓰이지 않으므로 OK
    println!("{words:?}");
}
```

```text
len = 8, 2
["rust!", "java!"]
```

- `&T`: **공유(불변) 참조**. 읽기만 가능하다.
- `&mut T`: **가변 참조**. 읽고 쓸 수 있다.
- 매개변수 타입 `&[String]`은 "String들의 슬라이스를 빌린다"는 뜻이다. `&Vec<String>`을 넘기면 자동으로 슬라이스로 바뀐다. 슬라이스는 [8절](#8-string과-str-그리고-슬라이스)에서 다룬다.

빌린 값은 원래 주인이 그대로 소유하고 있으므로, 함수가 끝나도 drop되지 않는다.

### 5.1 빌림 규칙: aliasing XOR mutation

빌림에는 규칙이 딱 두 개 있다.

1. 어느 시점이든 **`&mut` 하나** 또는 **`&` 여러 개** 중 하나만 존재할 수 있다. (둘을 동시에 가질 수 없다)
2. 참조는 항상 **유효한 값**을 가리켜야 한다.

규칙 1을 흔히 **aliasing XOR mutation**이라고 부른다. "여러 곳에서 볼 수 있다(aliasing)"와 "바꿀 수 있다(mutation)" 중 하나만 허용한다는 뜻이다. 둘이 동시에 허용되면 "읽는 도중에 누가 바꿔 버리는" 종류의 버그가 생긴다. 단일 스레드에서는 반복 중 컬렉션 수정, 멀티 스레드에서는 데이터 레이스다.

위 예제에서 `r1`, `r2`가 살아 있는데 `&mut words`를 만들 수 있었던 것은 **NLL(Non-Lexical Lifetimes)** 덕분이다. 참조의 유효 범위는 블록 끝이 아니라 **마지막으로 사용된 지점**까지로 계산된다. `println!` 이후로 `r1`, `r2`를 쓰지 않으므로 그 뒤의 `&mut`는 충돌하지 않는다.

---

## 6. borrow checker가 막는 코드

### 6.1 E0499: 가변 참조 두 개

```rust
fn main() {
    let mut balance = 100;
    let a = &mut balance;
    let b = &mut balance;
    *a -= 30;
    *b += 50;
    println!("{balance}");
}
```

```text
error[E0499]: cannot borrow `balance` as mutable more than once at a time
 --> e0499.rs:4:13
  |
3 |     let a = &mut balance;
  |             ------------ first mutable borrow occurs here
4 |     let b = &mut balance;
  |             ^^^^^^^^^^^^ second mutable borrow occurs here
5 |     *a -= 30;
  |     -------- first borrow later used here

error: aborting due to 1 previous error

For more information about this error, try `rustc --explain E0499`.
```

단일 스레드에서는 이 코드가 실제로 위험하지 않아 보인다. 하지만 컴파일러는 "같은 값을 바꿀 수 있는 경로가 둘"이라는 구조 자체를 금지한다. 덕분에 `&mut`를 받은 함수는 **실행되는 동안 이 값을 바꾸는 것은 나 혼자뿐**이라고 가정할 수 있다. 이 보장은 [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/)에서 다루는 스레드 안전성의 기반이 된다.

### 6.2 E0502: 읽는 중에 바꾸기

백엔드 코드에서 실제로 자주 만나는 형태다.

```rust
fn main() {
    let mut orders = vec![String::from("A-1"), String::from("A-2")];
    let first = &orders[0];
    orders.push(String::from("A-3"));
    println!("first = {first}");
}
```

```text
error[E0502]: cannot borrow `orders` as mutable because it is also borrowed as immutable
 --> e0502.rs:4:5
  |
3 |     let first = &orders[0];
  |                  ------ immutable borrow occurs here
4 |     orders.push(String::from("A-3"));
  |     ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^ mutable borrow occurs here
5 |     println!("first = {first}");
  |                        ----- immutable borrow later used here

error: aborting due to 1 previous error

For more information about this error, try `rustc --explain E0502`.
```

왜 막을까? `Vec`은 용량이 부족하면 더 큰 버퍼를 새로 할당하고 요소를 옮긴 뒤 **옛 버퍼를 해제**한다. 그러면 `first`는 해제된 메모리를 가리키게 된다. C++에서 `std::vector` 반복자 무효화로 알려진 버그다.

같은 코드를 Java로 쓰면 컴파일도 되고 실행도 정상이다.

```java
List<String> orders = new ArrayList<>(List.of("A-1", "A-2"));
String first = orders.get(0);
orders.add("A-3");
System.out.println("first = " + first); // 정상 동작
```

`first`가 가리키는 것은 리스트 내부 배열의 칸이 아니라 힙에 있는 `String` 객체이고, 그 객체는 `first`가 참조하는 한 GC가 살려 두기 때문이다. 즉 **JVM은 GC로 이 문제를 런타임에 해결하고, Rust는 컴파일 시점에 금지한다.**

다만 Java도 "읽는 중에 바꾸기"를 모두 허용하지는 않는다. `for (String o : orders) { orders.add(...); }`는 런타임에 `ConcurrentModificationException`을 던진다. Rust에서는 같은 코드가 E0502로 컴파일 단계에서 걸린다. 같은 종류의 실수를 Java는 실행해 봐야 알고, Rust는 빌드할 때 안다.

### 6.3 고치는 방법

borrow checker 에러는 보통 다음 중 하나로 해결한다.

| 방법 | 예 | 언제 |
|------|----|------|
| 참조를 쓰는 순서를 바꾼다 | `println!`을 `push` 앞으로 | 참조가 실제로 그 시점까지 필요 없을 때 |
| 필요한 값만 복제한다 | `let first = orders[0].clone();` | 작은 값이고, 원본과 독립적이어도 될 때 |
| 인덱스를 들고 있는다 | `let first_idx = 0;` | 참조 대신 위치만 기억해도 될 때 |
| 소유권 구조를 바꾼다 | `Rc`, `RefCell`, `Arc` 등 | 여러 곳에서 정말로 공유해야 할 때 ([9절](#9-그래도-공유해야-한다면-rc와-refcell)) |

---

## 7. Java/Kotlin + GC와 나란히 보기

지금까지 내용을 한 표로 정리하면 다음과 같다.

| 관점 | Java/Kotlin (JVM) | Rust |
|------|-------------------|------|
| 힙 해제 시점 | GC가 도달 불가능을 판단한 뒤, 정확한 시점은 GC가 결정 | 소유자가 스코프를 벗어나는 시점 (컴파일 시 결정) |
| 해제 비용이 드러나는 곳 | GC 일시 정지, GC 스레드의 CPU 사용 | `drop` 호출 지점 (보통 스코프 끝) |
| 대입 `b = a` | 참조 복사, 둘 다 유효 | 비 `Copy` 타입은 move, `a`는 무효 |
| 같은 객체를 여러 곳에서 수정 | 언제든 가능 (스레드 안전은 개발자 책임) | `&mut`는 한 번에 하나, 컴파일러가 강제 |
| null | 있음 (Kotlin은 타입으로 구분) | safe Rust의 참조에는 없음, `Option<T>`로 표현 ([에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/)) |
| 리소스 정리 | `try-with-resources`, `use { }`, 호출자가 기억해야 함 | `Drop`, 스코프 끝에서 자동 |
| 대표적인 메모리 문제 | 메모리 누수(참조가 남아 수거 불가), OOM | use-after-free, double free, 댕글링 참조는 컴파일 에러로 바뀜. 누수(계속 커지는 컬렉션, `Rc` 순환, `mem::forget`)와 OOM은 여전히 가능 (메모리 할당 실패 시 기본 동작은 abort) |

여기서 "Rust가 더 빠르다" 같은 일반화는 하지 않겠다. JVM의 GC와 JIT는 많은 워크로드에서 충분히 빠르고, 할당 비용도 TLAB 덕분에 매우 싸다. 차이의 핵심은 속도보다 **해제 시점과 공유 규칙이 어디서 결정되느냐**다. JVM은 런타임이, Rust는 컴파일러가 결정한다. 그만큼 Rust는 코드를 쓰는 사람에게 더 많은 정보를 요구한다.

---

## 8. String과 &str, 그리고 슬라이스

Java에는 문자열 타입이 `String` 하나지만, Rust에는 자주 쓰는 것이 두 개 있다.

| 타입 | 소유 | 저장 위치 | 가변 | 비유 |
|------|------|-----------|------|------|
| `String` | 소유함 | 힙 버퍼 (ptr, len, capacity) | `let mut`이면 가변 | `StringBuilder`에 가까움 |
| `&str` | 빌림 | 어딘가에 있는 UTF-8 바이트를 가리킴 (ptr, len) | 불가 | 문자열의 "보기(view)" |

문자열 리터럴 `"hello"`의 타입은 `&'static str`이다. 프로그램 바이너리에 박혀 있는 데이터를 가리키는 참조이며, `'static`의 의미는 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#3-static의-두-가지-의미)에서 다룬다.

함수 인자로 문자열을 받을 때는 보통 `&str`을 쓴다. `&String`은 `&str`로 자동 변환(deref coercion)되므로 둘 다 받을 수 있기 때문이다.

```rust
fn first_word(s: &str) -> &str {
    match s.find(' ') {
        Some(i) => &s[..i],
        None => s,
    }
}

fn main() {
    let owned: String = String::from("hello world");
    let literal: &str = "fearless concurrency";

    // &String은 &str로 자동 변환(deref coercion)되므로 둘 다 받을 수 있다
    println!("{}", first_word(&owned));
    println!("{}", first_word(literal));

    let nums = [10, 20, 30, 40, 50];
    let middle: &[i32] = &nums[1..4];
    println!("{middle:?}");
}
```

```text
hello
fearless
[20, 30, 40]
```

`&s[..i]`와 `&nums[1..4]`가 **슬라이스**다. 원본의 일부를 복사하지 않고 (시작 포인터, 길이)로 가리킨다. Java의 `String.substring()`은 Java 7u6 이후 새 문자열을 복사해서 만든다. Rust의 슬라이스는 복사하지 않는 대신 원본보다 오래 살 수 없다. 이 제약을 컴파일러가 어떻게 검사하는지가 라이프타임이다.

> 주의: `&s[..i]`의 인덱스는 **바이트** 단위다. 한글처럼 여러 바이트로 인코딩된 문자 중간을 자르면 런타임에 panic이 난다. 위 예제는 `find`가 돌려준 경계(공백 위치)로 자르므로 안전하다.

---

## 9. 그래도 공유해야 한다면: Rc와 RefCell

"주인은 하나"라는 규칙으로 표현하기 어려운 구조도 있다. 그래프, 여러 핸들러가 함께 쓰는 캐시, 부모와 자식이 서로를 참조하는 트리 같은 것들이다. 이럴 때 표준 라이브러리의 스마트 포인터를 쓴다.

- `Rc<T>`: 참조 카운트로 **소유자를 여럿** 둔다. 마지막 `Rc`가 drop될 때 값이 해제된다. `Rc::clone`은 데이터를 복사하지 않고 카운트만 올린다.
- `RefCell<T>`: 빌림 규칙 검사를 **컴파일 시점에서 런타임으로** 미룬다. 규칙을 어기면 컴파일 에러 대신 panic이 난다.

JVM 관점에서 보면 `Rc<RefCell<T>>`가 Java의 "그냥 객체 참조"에 가장 가깝다. 그만큼 Rust는 이 형태를 기본값이 아니라 **명시적으로 선택해야 하는 비용**으로 둔다. `Rc`는 여러 스레드에서 쓸 수 없고, 스레드 사이에서는 `Arc`와 `Mutex`를 쓴다. 실행 예제와 런타임 panic, 타입별 비교표는 [라이프타임과 트레이트의 스마트 포인터 절](/2026/12/07/rust-lifetimes-traits/#7-스마트-포인터-box-rc-refcell-arc-mutex)에, 왜 `Rc`를 다른 스레드로 보낼 수 없는지는 [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#61-왜-rc는-send가-아닌가)에 정리했다.

---

## 정리

- Rust의 모든 값에는 주인이 하나 있고, 주인이 스코프를 벗어나면 즉시 drop된다. GC가 하던 일을 컴파일러가 소유권 추적으로 대신한다.
- 비 `Copy` 타입의 대입과 함수 인자 전달은 **move**다. 원본을 계속 쓰려면 빌리거나(`&`), 명시적으로 복제(`clone`)한다.
- 빌림 규칙은 **`&mut` 하나 또는 `&` 여러 개**다. 이 규칙 하나가 반복 중 수정, 해제된 메모리 참조, 데이터 레이스를 컴파일 단계에서 막는다.
- E0382(move 후 사용), E0499(가변 참조 둘), E0502(읽는 중 수정)는 Rust를 배우는 동안 가장 자주 만나는 에러다. 메시지에 원인과 해결책이 대부분 들어 있다.
- 함수 인자로는 `String`보다 `&str`, `Vec<T>`보다 `&[T]`를 받는 것이 기본이다.
- 정말로 공유가 필요하면 `Rc`/`RefCell`(단일 스레드), `Arc`/`Mutex`(멀티 스레드)를 쓴다.

다음으로 읽을 글로는 참조가 "얼마나 오래" 유효한지를 다루는 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/), 그리고 `Result`와 스레드 안전성을 다루는 [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/)이 있다. 시리즈 후반부로 [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/), [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/), [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)가 이어진다. 이어서 [모듈과 Cargo](/2026/12/14/rust-modules-cargo/), [테스트와 벤치마크](/2026/12/14/rust-testing-benchmarks/), [관측성과 배포](/2026/12/14/rust-observability-deployment/)에서 프로젝트 구성부터 운영까지 다룬다.

## 참고 자료

- [The Rust Programming Language, 4장 Understanding Ownership](https://doc.rust-lang.org/book/ch04-00-understanding-ownership.html)
- [Rust 컴파일러 에러 인덱스](https://doc.rust-lang.org/error_codes/error-index.html)
- [std::ops::Drop](https://doc.rust-lang.org/std/ops/trait.Drop.html)
