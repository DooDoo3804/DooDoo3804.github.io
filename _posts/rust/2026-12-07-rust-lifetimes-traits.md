---
title: "Rust 라이프타임과 트레이트: 참조의 유효 범위와 Java 인터페이스 너머"
subtitle: "라이프타임 생략 규칙, 'static, 트레이트와 제네릭, monomorphization과 dyn Trait, 스마트 포인터"
layout: post
date: "2026-12-07"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, lifetime, trait, generics, dyn trait, monomorphization, type erasure, rc, arc, refcell, mutex"
description: "Java/Kotlin 개발자를 위한 Rust 라이프타임과 트레이트 정리. 라이프타임 표기와 생략 규칙, 댕글링 참조 방지, 'static, 트레이트와 Java 인터페이스 비교, 제네릭과 트레이트 바운드, monomorphization·dyn Trait·JVM 타입 소거, 표준 트레이트와 Rc·Arc·RefCell·Mutex를 실행한 예제로 설명합니다."
series: "Rust 마스터"
series_order: 2
tags:
  - Rust
  - Lifetime
  - Trait
  - Generics
  - Java
categories:
  - rust
---

## 들어가며

[소유권과 빌림](/2026/12/07/rust-ownership-borrowing/)에서 참조(`&T`, `&mut T`)를 빌려 쓰는 규칙을 봤다. 남은 질문은 두 가지다.

1. 빌린 참조는 **얼마나 오래** 유효한가? 컴파일러는 그것을 어떻게 아는가? → **라이프타임**
2. Java의 인터페이스와 제네릭에 해당하는 것은 무엇이고, 실행 시점에 어떻게 동작하는가? → **트레이트**

라이프타임은 Java/Kotlin에 대응하는 개념이 없어서 처음에 가장 막히는 부분이다. 트레이트는 반대로 인터페이스와 비슷해 보여서 차이를 놓치기 쉽다. 이 글은 두 주제를 JVM 개발자의 시선으로 정리하고, 마지막에 `Rc`, `Arc`, `RefCell`, `Mutex` 같은 스마트 포인터를 한자리에 모아 비교한다.

**실행 환경:** `rustc 1.98.1`, edition 2024. 모든 예제는 Cargo 프로젝트에서 `cargo run`으로 실행했고, 에러 예제는 `rustc --edition 2024`로 컴파일한 출력을 그대로 붙였다. 출력의 로컬 경로는 가렸고, panic 출력의 thread id는 실행할 때마다 바뀐다.

---

## 1. 라이프타임: 참조가 유효한 구간

### 1.1 댕글링 참조는 컴파일되지 않는다

```rust
fn main() {
    let r;
    {
        let x = String::from("short-lived");
        r = &x;
    }
    println!("{r}");
}
```

```text
error[E0597]: `x` does not live long enough
 --> e0597.rs:5:13
  |
4 |         let x = String::from("short-lived");
  |             - binding `x` declared here
5 |         r = &x;
  |             ^^ borrowed value does not live long enough
6 |     }
  |     - `x` dropped here while still borrowed
7 |     println!("{r}");
  |                - borrow later used here

error: aborting due to 1 previous error

For more information about this error, try `rustc --explain E0597`.
```

`x`는 안쪽 블록이 끝날 때 drop되는데, `r`은 그 뒤에도 `x`를 가리키려 한다. Java라면 `r`이 객체를 참조하는 동안 GC가 객체를 살려 두므로 문제가 되지 않는다. Rust에는 GC가 없으므로 **"참조는 원본보다 오래 살 수 없다"**를 컴파일러가 검사한다. 이때 각 참조가 유효한 구간을 **라이프타임(lifetime)**이라고 부른다.

대부분의 경우 라이프타임은 컴파일러가 알아서 추론한다. 개발자가 직접 적어야 하는 경우는 **함수 시그니처나 구조체 정의만 보고는 관계를 알 수 없을 때**뿐이다.

### 1.2 라이프타임 표기가 필요한 순간

두 문자열 중 긴 쪽을 반환하는 함수를 생각해 보자.

```rust
fn longest(x: &str, y: &str) -> &str {
    if x.len() >= y.len() { x } else { y }
}

fn main() {
    println!("{}", longest("a", "bb"));
}
```

```text
error[E0106]: missing lifetime specifier
 --> e0106.rs:1:33
  |
1 | fn longest(x: &str, y: &str) -> &str {
  |               ----     ----     ^ expected named lifetime parameter
  |
  = help: this function's return type contains a borrowed value, but the signature does not say whether it is borrowed from `x` or `y`
help: consider introducing a named lifetime parameter
  |
1 | fn longest<'a>(x: &'a str, y: &'a str) -> &'a str {
  |           ++++     ++          ++          ++

error: aborting due to 1 previous error

For more information about this error, try `rustc --explain E0106`.
```

반환값이 `x`에서 왔는지 `y`에서 왔는지 시그니처만으로는 알 수 없다. 호출하는 쪽에서는 반환된 참조를 언제까지 써도 되는지 판단할 근거가 없다. 그래서 개발자가 관계를 적어 줘야 한다.

```rust
fn longest<'a>(x: &'a str, y: &'a str) -> &'a str {
    if x.len() >= y.len() { x } else { y }
}
```

`'a`는 "어떤 구간"을 가리키는 이름이다. 이 시그니처는 **"반환된 참조는 `x`와 `y`가 둘 다 유효한 구간 동안만 쓸 수 있다"**는 약속이다. 라이프타임 표기는 값의 수명을 늘리거나 바꾸지 않는다. 이미 존재하는 관계를 컴파일러에게 **설명**할 뿐이다.

이 약속을 어기는 호출은 호출하는 쪽에서 막힌다.

```rust
fn main() {
    let a = String::from("borrow checker");
    let result;
    {
        let b = String::from("lifetime");
        result = longest(&a, &b);
    }
    println!("{result}");
}
```

```text
error[E0597]: `b` does not live long enough
  --> e0597_longest.rs:10:30
   |
 9 |         let b = String::from("lifetime");
   |             - binding `b` declared here
10 |         result = longest(&a, &b);
   |                              ^^ borrowed value does not live long enough
11 |     }
   |     - `b` dropped here while still borrowed
12 |     println!("{result}");
   |                ------ borrow later used here

error: aborting due to 1 previous error

For more information about this error, try `rustc --explain E0597`.
```

실제 실행에서 반환되는 것은 더 긴 `a`이지만, 컴파일러는 **시그니처만 보고** 판단한다. 시그니처는 "둘 중 짧은 쪽만큼만 유효하다"고 말했으므로 `b`가 사라진 뒤의 사용을 거부한다. `println!`을 안쪽 블록으로 옮기면 컴파일된다.

### 1.3 라이프타임 생략 규칙

`fn first_word(s: &str) -> &str`처럼 라이프타임 없이도 컴파일되는 함수가 많은 이유는 **생략 규칙(elision rules)** 때문이다. 컴파일러는 다음 세 규칙을 순서대로 적용하고, 그래도 출력 라이프타임이 정해지지 않을 때만 E0106을 낸다.

| 규칙 | 내용 | 예 |
|------|------|----|
| 1 | 참조 매개변수마다 각자 다른 라이프타임을 부여한다 | `fn f(x: &str, y: &str)` → `fn f<'a, 'b>(x: &'a str, y: &'b str)` |
| 2 | 입력 라이프타임이 **정확히 하나**면 모든 출력 참조에 그것을 쓴다 | `fn first_word(s: &str) -> &str` → 반환값은 `s`에서 빌린 것 |
| 3 | 메서드에 `&self`나 `&mut self`가 있으면 출력 참조에 `self`의 라이프타임을 쓴다 | `fn level(&self) -> &str` → 반환값은 `self`에서 빌린 것 |

`longest`는 입력 참조가 둘이고 `self`도 없어서 규칙 2, 3이 적용되지 않는다. 그래서 직접 적어야 했다.

### 1.4 빌릴 곳이 없는 참조 반환

Java 개발자가 자주 시도하는 형태가 하나 더 있다. 함수 안에서 만든 값의 참조를 반환하는 것이다.

```rust
fn make_greeting() -> &String {
    let s = String::from("hello");
    &s
}

fn main() {
    println!("{}", make_greeting());
}
```

```text
error[E0106]: missing lifetime specifier
 --> e0106_return.rs:1:23
  |
1 | fn make_greeting() -> &String {
  |                       ^ expected named lifetime parameter
  |
  = help: this function's return type contains a borrowed value, but there is no value for it to be borrowed from
help: consider using the `'static` lifetime, but this is uncommon unless you're returning a borrowed value from a `const` or a `static`
  |
1 | fn make_greeting() -> &'static String {
  |                        +++++++
help: instead, you are more likely to want to return an owned value
  |
1 - fn make_greeting() -> &String {
1 + fn make_greeting() -> String {
  |

error: aborting due to 1 previous error

For more information about this error, try `rustc --explain E0106`.
```

컴파일러의 두 번째 제안이 정답이다. 함수 안에서 만든 값은 **소유권째(`String`) 반환**한다. move는 스택의 (ptr, len, capacity)만 옮기므로 힙 데이터를 복사하지 않는다.

---

## 2. 참조를 들고 있는 구조체

구조체 필드가 참조라면, 구조체 자체가 그 참조보다 오래 살 수 없다. 이 관계를 라이프타임 파라미터로 표기한다. 로그 한 줄을 복사 없이 파싱하는 예제다.

```rust
fn longest<'a>(x: &'a str, y: &'a str) -> &'a str {
    if x.len() >= y.len() { x } else { y }
}

// 구조체가 참조를 들고 있으면 라이프타임 파라미터가 필요하다
struct LogLine<'a> {
    level: &'a str,
    message: &'a str,
}

impl<'a> LogLine<'a> {
    fn parse(raw: &'a str) -> Option<LogLine<'a>> {
        let (level, message) = raw.split_once(' ')?;
        Some(LogLine { level, message })
    }

    // 생략 규칙 3: &self가 있으면 반환 라이프타임은 self를 따른다
    fn level(&self) -> &str {
        self.level
    }
}

const SERVICE_NAME: &str = "order-api";

fn main() {
    let a = String::from("borrow checker");
    let result;
    {
        let b = String::from("lifetime");
        result = longest(&a, &b);
        println!("longest = {result}");
    }

    let raw = String::from("ERROR payment timeout");
    if let Some(line) = LogLine::parse(&raw) {
        println!("[{}] {}", line.level(), line.message);
    }

    let s: &'static str = "바이너리에 박혀 있는 문자열";
    println!("{SERVICE_NAME} / {s}");
}
```

```text
longest = borrow checker
[ERROR] payment timeout
order-api / 바이너리에 박혀 있는 문자열
```

`LogLine<'a>`는 "이 구조체는 `'a` 동안 유효한 어떤 문자열을 빌리고 있다"는 뜻이다. `LogLine`은 `raw`보다 오래 살 수 없고, 이를 어기면 컴파일러가 막는다. (`split_once(' ')?`의 `?`는 `None`이면 바로 `None`을 반환한다는 뜻이며, [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#2--연산자와-from-변환)에서 자세히 다룬다.)

실무에서는 **구조체에는 소유 타입(`String`, `Vec<T>`)을 두는 것이 기본**이다. 참조를 들고 있는 구조체는 위 파서처럼 짧게 살면서 복사를 피하고 싶을 때 쓴다.

---

## 3. `'static`의 두 가지 의미

`'static`은 문맥에 따라 다른 것을 뜻해서 자주 오해된다.

| 형태 | 의미 | 예 |
|------|------|----|
| `&'static T` | 프로그램이 끝날 때까지 유효한 데이터를 가리키는 참조 | 문자열 리터럴 `"hello"`, `static` 변수 |
| `T: 'static` (트레이트 바운드) | `T` 안에 `'static`이 아닌 참조가 **없다**. `T`가 영원히 산다는 뜻이 아니다 | `String`, `Vec<u8>`, `i32`는 모두 `'static`을 만족한다 |

두 번째 의미는 [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#5-스레드와-move-클로저)에서 `thread::spawn`의 시그니처(`F: Send + 'static`)를 볼 때 다시 나온다. 새 스레드는 현재 함수보다 오래 살 수 있으므로, 지역 변수를 빌린 클로저를 넘길 수 없다는 뜻이다. `String`을 소유한 클로저는 그 `String`을 언제 drop하든 상관없으므로 `'static`을 만족한다.

E0106 에러가 났을 때 `'static`을 붙여 해결하려는 것은 대부분 잘못된 방향이다. 컴파일러도 위 출력의 help 문구에서 "uncommon"이라고 덧붙인다.

---

## 4. 트레이트: Java 인터페이스와 닮은 점, 다른 점

트레이트는 "타입이 할 수 있는 동작의 집합"이다. 생김새는 Java 인터페이스와 비슷하다.

{% raw %}
```rust
trait Notifier {
    fn channel(&self) -> String;

    // 기본 구현 (Java의 default method와 비슷)
    fn send(&self, msg: &str) -> String {
        format!("[{}] {}", self.channel(), msg)
    }
}

struct Email {
    to: String,
}

struct Slack {
    webhook: String,
}

impl Notifier for Email {
    fn channel(&self) -> String {
        format!("email:{}", self.to)
    }
}

impl Notifier for Slack {
    fn channel(&self) -> String {
        format!("slack:{}", self.webhook)
    }
    fn send(&self, msg: &str) -> String {
        format!("POST {} {{\"text\":\"{}\"}}", self.webhook, msg)
    }
}
```
{% endraw %}

같은 것을 Kotlin으로 쓰면 다음과 같다.

```kotlin
interface Notifier {
    fun channel(): String
    fun send(msg: String): String = "[${channel()}] $msg"
}

class Email(private val to: String) : Notifier {
    override fun channel() = "email:$to"
}
```

비슷해 보이지만 중요한 차이가 있다.

| 관점 | Java/Kotlin 인터페이스 | Rust 트레이트 |
|------|----------------------|--------------|
| 구현 위치 | 클래스 선언부 (`class Email : Notifier`) | 타입 정의와 분리된 `impl Trait for Type` 블록 |
| 기존 타입에 구현 | 불가 (`String`이 내 인터페이스를 구현하게 할 수 없음, Kotlin은 확장 함수로 우회) | 가능. 단, 트레이트나 타입 중 하나는 내 크레이트에 있어야 한다 (orphan rule) |
| 상속 | 클래스 상속 + 인터페이스 구현 | 구조체 상속 없음. 트레이트끼리의 상위 트레이트(supertrait)만 있음 |
| 필드 | 인터페이스는 상태를 갖지 않음 (추상 클래스는 가능) | 트레이트는 상태를 갖지 않음 |
| 연관 타입 | 없음 (제네릭 파라미터로 표현) | `type Item;` 같은 연관 타입 지원 (`Iterator`가 대표적) |
| 디스패치 | 기본이 가상 호출 (JIT가 인라이닝·탈가상화 가능) | 제네릭은 정적 디스패치, `dyn Trait`일 때만 동적 디스패치 |

마지막 줄이 가장 큰 차이이고, 다음 절에서 자세히 본다.

외부 트레이트를 내 타입에 구현하는 예로 `Display`(Java의 `toString()`에 해당)를 보자.

```rust
use std::fmt;

struct Money {
    won: i64,
}

impl fmt::Display for Money {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "{}원", self.won)
    }
}
```

`Display`는 표준 라이브러리 트레이트이고 `Money`는 내 타입이므로 orphan rule을 만족한다.

---

## 5. 제네릭, 트레이트 바운드, 그리고 디스패치

### 5.1 세 가지 쓰는 방식

위 `Notifier` 정의에 이어지는 코드다.

```rust
// 정적 디스패치: 호출되는 타입마다 별도 함수가 생성된다(monomorphization)
fn notify_static<T: Notifier>(n: &T, msg: &str) -> String {
    n.send(msg)
}

// where 절로 바운드를 분리해서 쓸 수도 있다
fn notify_all_static<T>(ns: &[T], msg: &str) -> Vec<String>
where
    T: Notifier,
{
    ns.iter().map(|n| n.send(msg)).collect()
}

// 동적 디스패치: vtable을 통해 런타임에 메서드를 찾는다
fn notify_dyn(ns: &[Box<dyn Notifier>], msg: &str) -> Vec<String> {
    ns.iter().map(|n| n.send(msg)).collect()
}

// impl Trait 반환: 구체 타입은 숨기고 "Iterator인 무언가"만 약속
fn even_squares(limit: u32) -> impl Iterator<Item = u32> {
    (1..=limit).filter(|n| n % 2 == 0).map(|n| n * n)
}

fn main() {
    let e = Email { to: "dev@example.com".into() };
    println!("{}", notify_static(&e, "배포 완료"));

    let emails = vec![Email { to: "a@example.com".into() }, Email { to: "b@example.com".into() }];
    println!("{:?}", notify_all_static(&emails, "점검 공지"));

    let mixed: Vec<Box<dyn Notifier>> = vec![
        Box::new(Email { to: "ops@example.com".into() }),
        Box::new(Slack { webhook: "https://hooks.example.com/x".into() }),
    ];
    for line in notify_dyn(&mixed, "장애 발생") {
        println!("{line}");
    }

    let v: Vec<u32> = even_squares(10).collect();
    println!("{v:?}");
    println!("{}", Money { won: 15_000 });
}
```

```text
[email:dev@example.com] 배포 완료
["[email:a@example.com] 점검 공지", "[email:b@example.com] 점검 공지"]
[email:ops@example.com] 장애 발생
POST https://hooks.example.com/x {"text":"장애 발생"}
[4, 16, 36, 64, 100]
15000원
```

- `T: Notifier`: **트레이트 바운드**. "`T`는 `Notifier`를 구현한 타입이어야 한다". Java의 `<T extends Notifier>`에 해당한다.
- `where` 절: 바운드가 길어질 때 시그니처를 읽기 쉽게 분리한다.
- `Box<dyn Notifier>`: **트레이트 객체**. 서로 다른 구체 타입(`Email`, `Slack`)을 한 `Vec`에 담을 수 있다. Java의 `List<Notifier>`와 가장 비슷하다.
- `impl Trait`(반환 위치): 구체 타입 이름을 숨긴다. 위 `even_squares`가 실제로 반환하는 타입은 `Map<Filter<RangeInclusive<u32>, …>, …>`처럼 이름을 적기 어려운 타입이다. 인자 위치의 `fn f(n: &impl Notifier)`는 `fn f<T: Notifier>(n: &T)`의 축약이다.

### 5.2 monomorphization vs dyn Trait vs 타입 소거

같은 "제네릭"이라도 실행 시점의 모습은 셋이 모두 다르다.

```text
Rust 제네릭 (monomorphization)          Rust dyn Trait (vtable)
notify_static::<Email>  ← 컴파일 시     Box<dyn Notifier> = ┌ data ptr ──▶ Email 값
notify_static::<Slack>  ← 각각 생성                         └ vtable ptr ─▶ (drop, size, align, channel, send)

JVM 제네릭 (type erasure)
notifyAll(List<Notifier>) → 메서드 디스크립터에는 notifyAll(List) 하나
                            요소 꺼낼 때 checkcast, 메서드는 invokeinterface
```

> vtable 그림은 현재 rustc 구현을 단순화한 예시이며, 언어 명세가 보장하는 배치가 아니다.

| 관점 | Rust 제네릭 `<T: Trait>` | Rust `dyn Trait` | Java/Kotlin 제네릭 |
|------|------------------------|------------------|-------------------|
| 컴파일 결과 | 사용된 타입마다 **별도 함수 복사본** 생성 (monomorphization) | 함수 하나, 트레이트 객체는 (데이터 포인터, vtable 포인터) 두 개로 된 fat pointer | 함수 하나, 메서드 디스크립터에서는 타입 파라미터가 **소거**되어 상한 타입(`Object` 등)으로 남음 (클래스 파일의 `Signature` 속성에는 제네릭 정보가 보존됨) |
| 메서드 호출 | 정적 디스패치, 인라이닝 가능 | vtable을 거치는 간접 호출 | `invokeinterface`/`invokevirtual`, JIT가 런타임 프로파일로 탈가상화·인라이닝 가능 |
| 서로 다른 타입을 한 컬렉션에 | 불가 (`Vec<T>`의 `T`는 하나) | 가능 (`Vec<Box<dyn Trait>>`) | 가능 (`List<Notifier>`) |
| 런타임에 타입 인자 확인 | 필요 없음 (이미 구체 타입) | 불가 (`Any`로 다운캐스트는 가능) | 불가 (`List<String>`과 `List<Int>`는 런타임에 같은 `List`), Kotlin은 `inline reified`로 일부 우회 |
| 기본형 | `Vec<i32>`는 `i32`를 그대로 저장 | - | `List<Integer>`는 박싱된 객체를 저장 |
| 비용 | 바이너리 크기와 컴파일 시간 증가 | 호출마다 간접 참조, 보통 힙 할당(`Box`) | 박싱, 캐스트 |

어느 쪽이 더 빠른지는 워크로드마다 다르고, 여기서 수치를 제시하지는 않는다. 실무 기준은 단순하다. **기본은 제네릭(정적 디스패치)**, 서로 다른 타입을 한 컬렉션에 담거나 플러그인처럼 런타임에 구현을 고를 때 **`dyn Trait`**을 쓴다.

---

## 6. 자주 쓰는 표준 트레이트

Java에서 `Object`가 기본으로 주는 `equals`, `hashCode`, `toString`, `clone`이 Rust에서는 각각 별개의 트레이트이고, 필요한 것만 골라 구현(대부분 `#[derive]`)한다.

| 트레이트 | 역할 | Java/Kotlin에서 가까운 것 | 보통 구현 방법 |
|----------|------|--------------------------|----------------|
| `Debug` | 개발자용 출력 `{:?}` | `toString()` (자동 생성 형태) / Kotlin `data class`의 `toString` | `#[derive(Debug)]` |
| `Display` | 사용자용 출력 `{}` | 직접 오버라이드한 `toString()` | 직접 `impl` |
| `Clone` | 명시적 복제 `.clone()` | `clone()`, 복사 생성자 | `#[derive(Clone)]` |
| `Copy` | 대입 시 move 대신 비트 복사 | 기본형의 값 의미론 | `#[derive(Clone, Copy)]`, 모든 필드가 `Copy`일 때만 가능 |
| `PartialEq` / `Eq` | `==` 비교 | `equals()` | `#[derive(PartialEq, Eq)]` |
| `Hash` | `HashMap` 키로 쓰기 | `hashCode()` | `#[derive(Hash)]` |
| `From` / `Into` | 타입 변환 | 정적 팩토리 `valueOf()`, 변환 생성자 | `From`만 구현하면 `Into`는 자동 |
| `Iterator` | `next()` 기반 순회 + 어댑터 | `Iterator` + Stream API | `next()`만 직접 구현 |

```rust
use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq)]
struct Point {
    x: i32,
    y: i32,
}

#[derive(Debug, Clone)]
struct User {
    id: u64,
    name: String, // String이 Copy가 아니므로 User도 Copy가 될 수 없다
}

impl fmt::Display for User {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "User#{}({})", self.id, self.name)
    }
}

struct UserId(u64);

impl From<u64> for UserId {
    fn from(v: u64) -> Self {
        UserId(v)
    }
}

// Iterator: next()만 구현하면 map/filter/sum 등을 공짜로 얻는다
struct Countdown {
    n: u32,
}

impl Iterator for Countdown {
    type Item = u32;
    fn next(&mut self) -> Option<u32> {
        if self.n == 0 {
            None
        } else {
            self.n -= 1;
            Some(self.n + 1)
        }
    }
}

fn main() {
    let p1 = Point { x: 1, y: 2 };
    let p2 = p1; // Copy: p1은 여전히 유효
    println!("{p1:?} {p2:?} same={}", p1 == p2);

    let u1 = User { id: 1, name: "doyoon".into() };
    let u2 = u1.clone(); // Clone: 명시적으로 복제
    println!("{u1} / {u2:?}");

    let id: UserId = 42.into(); // From을 구현하면 Into는 자동으로 따라온다
    let id2 = UserId::from(7);
    println!("{} {}", id.0, id2.0);

    let total: u32 = Countdown { n: 5 }.filter(|n| n % 2 == 1).sum();
    let all: Vec<u32> = Countdown { n: 3 }.collect();
    println!("odd sum = {total}, all = {all:?}");
}
```

```text
Point { x: 1, y: 2 } Point { x: 1, y: 2 } same=true
User#1(doyoon) / User { id: 1, name: "doyoon" }
42 7
odd sum = 9, all = [3, 2, 1]
```

몇 가지 짚을 점:

- `Copy`는 `Clone`을 전제로 한다. 그래서 `#[derive(Clone, Copy)]`를 함께 쓴다. `User`처럼 `String` 필드가 있으면 `Copy`를 derive할 수 없다.
- 표준 라이브러리에는 "`T: From<U>`이면 `U: Into<T>`"라는 포괄 구현(blanket impl)이 있다. 그래서 `From`만 구현해도 `.into()`를 쓸 수 있다. `From`은 [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#2--연산자와-from-변환)에서 에러 타입 변환의 핵심으로 다시 나온다.
- `Iterator`는 연관 타입 `type Item`과 `next()` 하나만 구현하면 `filter`, `map`, `sum`, `collect` 같은 어댑터를 모두 쓸 수 있다. Java Stream과 비슷하게 지연(lazy) 평가되며, `collect`나 `sum` 같은 소비 메서드를 부를 때 실제로 순회한다.

---

## 7. 스마트 포인터: Box, Rc, RefCell, Arc, Mutex

[소유권과 빌림](/2026/12/07/rust-ownership-borrowing/#9-그래도-공유해야-한다면-rc와-refcell)에서 짧게 소개한 스마트 포인터를 정리한다. 모두 "소유권 규칙은 지키되, 소유 방식을 바꾸는" 도구다.

```rust
use std::cell::RefCell;
use std::rc::Rc;

#[derive(Debug)]
struct Cache {
    hits: u32,
}

fn main() {
    // Box<T>: 힙에 하나의 소유자
    let boxed: Box<i64> = Box::new(1_000);
    println!("box = {boxed}");

    // Rc<RefCell<T>>: 단일 스레드에서 공유 + 내부 가변성
    let cache = Rc::new(RefCell::new(Cache { hits: 0 }));
    let handler_a = Rc::clone(&cache);
    let handler_b = Rc::clone(&cache);
    handler_a.borrow_mut().hits += 1;
    handler_b.borrow_mut().hits += 1;
    println!("rc cache = {:?}, owners = {}", cache.borrow(), Rc::strong_count(&cache));

    // RefCell의 빌림 규칙은 런타임에 검사된다
    let guard = cache.borrow_mut();
    println!("try_borrow while mut-borrowed: {:?}", cache.try_borrow().is_err());
    drop(guard);
}
```

```text
box = 1000
rc cache = Cache { hits: 2 }, owners = 3
try_borrow while mut-borrowed: true
```

`RefCell`은 빌림 규칙을 런타임에 검사한다. `try_borrow`처럼 실패를 값으로 받지 않고 `borrow_mut`를 두 번 부르면 **컴파일은 되지만 실행 중에 panic**이 난다.

```rust
use std::cell::RefCell;

fn main() {
    let cell = RefCell::new(vec![1, 2, 3]);
    let _first = cell.borrow_mut();
    let _second = cell.borrow_mut(); // 컴파일은 되지만 런타임에 panic
}
```

```text
thread 'main' (31329223) panicked at src/bin/p2_refcell_panic.rs:6:24:
RefCell already borrowed
note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
```

`RefCell`을 쓰면 borrow checker가 주던 컴파일 시점 보장을 런타임 검사로 바꾸는 셈이다. 꼭 필요한 곳에만 좁게 쓴다.

| 타입 | 소유자 수 | 가변성 | 스레드 | 검사 시점 | JVM에서 가까운 것 |
|------|-----------|--------|--------|-----------|------------------|
| `Box<T>` | 1 | 소유자가 `mut`이면 가변 | 소유권째 다른 스레드로 이동 가능 (`T: Send`일 때) | 컴파일 | 힙 객체 하나를 가리키는 유일한 참조 |
| `Rc<T>` | 여럿 (참조 카운트) | 불변 | 단일 스레드 전용 | 컴파일 | 공유 참조 (단, GC가 아니라 카운트로 해제) |
| `RefCell<T>` | 1 | 내부 가변성 (`&`로도 수정) | 여러 스레드가 동시에 공유 불가 (`Sync` 아님) | **런타임** (위반 시 panic) | - |
| `Arc<T>` | 여럿 (원자적 카운트) | 불변 | 멀티 스레드 | 컴파일 | 여러 스레드가 공유하는 참조 |
| `Mutex<T>` | 1 | 잠금을 얻으면 가변 | 멀티 스레드 | 런타임 (잠금) | `synchronized` / `ReentrantLock` + 보호할 데이터 |

조합 공식은 이렇게 외우면 된다.

- 단일 스레드에서 공유하면서 수정: **`Rc<RefCell<T>>`**
- 여러 스레드에서 공유하면서 수정: **`Arc<Mutex<T>>`** (읽기가 압도적으로 많으면 `Arc<RwLock<T>>`)

Java의 `synchronized`는 지정한 **객체의 모니터**를 획득하고(JLS §14.19), 그 모니터로 어떤 데이터를 보호하는지는 개발자가 기억해야 한다. Rust의 `Mutex<T>`는 **데이터를 감싸고** 있어서, 잠금을 얻지 않으면 안의 값에 접근할 방법 자체가 없다. 잠금은 `lock()`이 돌려준 `MutexGuard`가 drop될 때 풀린다. [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/#4-drop과-raii-해제-시점이-코드에-보인다)에서 다룬 RAII가 여기서도 쓰인다.

`Arc<Mutex<T>>`로 여러 스레드가 카운터를 올리는 실행 예제와, `Rc`가 왜 다른 스레드로 넘어가지 못하는지는 [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#7-arcmutex-공유-상태)에서 컴파일 에러와 함께 다룬다.

---

## 정리

- 라이프타임은 참조가 유효한 구간이다. 표기(`'a`)는 수명을 바꾸지 않고, 입력과 출력 참조 사이의 **관계를 설명**한다.
- 생략 규칙 세 가지 덕분에 대부분의 함수는 라이프타임을 적지 않아도 된다. 입력 참조가 여럿이고 `self`가 없을 때 주로 직접 적는다.
- 함수 안에서 만든 값은 참조가 아니라 소유권째 반환한다. `'static`을 붙여 E0106을 해결하려는 것은 대부분 잘못된 방향이다.
- `T: 'static`은 "`T` 안에 짧은 참조가 없다"는 뜻이지, `T`가 영원히 산다는 뜻이 아니다.
- 트레이트는 인터페이스와 비슷하지만 기존 타입에도 구현할 수 있고, 제네릭은 monomorphization으로 정적 디스패치된다. 서로 다른 타입을 섞어야 할 때만 `dyn Trait`(vtable)을 쓴다. JVM 제네릭은 타입 소거 방식이라 런타임 모습이 다르다.
- `Rc<RefCell<T>>`는 단일 스레드, `Arc<Mutex<T>>`는 멀티 스레드에서의 공유 + 수정 공식이다.

이 시리즈의 다른 글로 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/), [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/), [이터레이터와 클로저](/2026/12/07/rust-iterators-closures/), [async/await와 Tokio](/2026/12/07/rust-async-tokio/), [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/)가 있다. 스마트 포인터와 트레이트 객체는 [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/)과 [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/)에서 더 깊이 다루고, 실전 예제는 [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)에 있다. 이어서 [모듈과 Cargo](/2026/12/14/rust-modules-cargo/), [테스트와 벤치마크](/2026/12/14/rust-testing-benchmarks/), [관측성과 배포](/2026/12/14/rust-observability-deployment/)에서 프로젝트 구성부터 운영까지 다룬다.

## 참고 자료

- [The Rust Programming Language, 10장 Generic Types, Traits, and Lifetimes](https://doc.rust-lang.org/book/ch10-00-generics.html)
- [The Rust Programming Language, 15장 Smart Pointers](https://doc.rust-lang.org/book/ch15-00-smart-pointers.html)
- [The Rust Reference, Lifetime elision](https://doc.rust-lang.org/reference/lifetime-elision.html)
- [The Rust Programming Language, 18장 Using Trait Objects](https://doc.rust-lang.org/book/ch18-02-trait-objects.html)
