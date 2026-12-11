---
title: "Rust 제네릭과 트레이트 객체 심화: 단형화, vtable, 그리고 고아 규칙"
subtitle: "nm으로 보는 monomorphization, fat pointer와 dyn 호환성, 연관 타입 vs 제네릭 파라미터, impl Trait, 블랭킷 impl, 고아 규칙과 newtype, Java 타입 소거와 비교"
layout: post
date: "2026-12-10"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, generics, monomorphization, trait object, dyn, vtable, fat pointer, dyn compatibility, object safety, associated type, impl trait, blanket impl, orphan rule, coherence, newtype, java, type erasure"
description: "Java/Kotlin 개발자를 위한 Rust 제네릭과 트레이트 객체 심화. nm과 javap로 확인한 단형화와 타입 소거, fat pointer 크기와 Any 다운캐스트, dyn 호환성(객체 안전성) 규칙과 where Self: Sized·clone_box 패턴, 연관 타입과 제네릭 파라미터의 선택 기준, impl Trait의 한계, 블랭킷 impl과 확장 트레이트, 고아 규칙(E0117)과 newtype을 실행한 예제로 설명합니다."
series: "Rust 마스터"
series_order: 8
tags:
  - Rust
  - Generics
  - Trait
  - Java
categories:
  - rust
---

## 들어가며

Java 개발자가 Rust 제네릭을 처음 보면 익숙하다고 느낀다. `fn find<T: Entity>(id: u64) -> T`는 `<T extends Entity> T find(long id)`와 거의 같아 보인다. 그런데 조금만 써 보면 낯선 일이 생긴다. `T::default()`처럼 타입 파라미터의 정적 메서드를 부를 수 있고, 어떤 트레이트는 `dyn`으로 못 쓴다는 에러가 나며, 남의 타입에 남의 트레이트를 구현하려 하면 컴파일러가 막는다.

이 차이는 대부분 한 가지에서 나온다. **Java 제네릭은 컴파일 후 지워지고(type erasure), Rust 제네릭은 타입마다 코드를 새로 만든다(monomorphization).** [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#52-monomorphization-vs-dyn-trait-vs-타입-소거)에서 이 차이를 표 한 장으로 정리했고, 클로저 반환에서 `impl Fn`과 `Box<dyn Fn>`을 고르는 기준은 [이터레이터와 클로저](/2026/12/07/rust-iterators-closures/#4-클로저-반환하기-impl-fn과-boxdyn-fn)에서 다뤘다. 이 글은 그 표를 반복하지 않고, 실제 바이너리와 바이트코드로 차이를 확인한 뒤 실무에서 부딪히는 규칙들(dyn 호환성, 연관 타입, 블랭킷 impl, 고아 규칙, newtype)로 넘어간다.

**실행 환경:** `rustc 1.98.1`, edition 2024, aarch64-apple-darwin. 외부 크레이트는 쓰지 않았다. 모든 예제는 Cargo 프로젝트에서 `cargo run`으로 실행했고 `cargo clippy` 경고가 없는 것을 확인했다. 에러 예제는 `rustc --edition 2024`로 컴파일한 출력이며, 맨 끝의 `aborting due to` 줄은 생략했다. Java 예제는 Amazon Corretto 17.0.11의 `javac`/`java`/`javap`로 실행했다.

---

## 1. 단형화(monomorphization)를 눈으로 확인하기

### 1.1 Rust: 타입마다 함수가 하나씩 생긴다

엔티티 타입마다 테이블 이름을 가진 트레이트와, 그것을 쓰는 제네릭 함수다.

```rust
use std::any::type_name;

trait Entity: Default + std::fmt::Debug {
    const TABLE: &'static str; // 연관 상수
}

#[derive(Default, Debug)]
struct User; // 필드는 생략했다

#[derive(Default, Debug)]
struct Order;

impl Entity for User {
    const TABLE: &'static str = "users";
}

impl Entity for Order {
    const TABLE: &'static str = "orders";
}

// 인스턴스 없이 T의 연관 상수와 연관 함수(T::default)를 부른다.
#[inline(never)]
fn find_by_id<T: Entity>(id: u64) -> (String, T) {
    let sql = format!("SELECT * FROM {} WHERE id = {id}", T::TABLE);
    let row = T::default(); // Java라면 new T()는 컴파일되지 않는다
    println!("  T = {}", type_name::<T>());
    (sql, row)
}

fn main() {
    let (sql, u) = find_by_id::<User>(1);
    println!("{sql} -> {u:?}");
    let (sql, o) = find_by_id::<Order>(2);
    println!("{sql} -> {o:?}");
    println!("Vec<String> = {}, Vec<i32> = {}", type_name::<Vec<String>>(), type_name::<Vec<i32>>());
}
```

```text
  T = g1_mono::User
SELECT * FROM users WHERE id = 1 -> User
  T = g1_mono::Order
SELECT * FROM orders WHERE id = 2 -> Order
Vec<String> = alloc::vec::Vec<alloc::string::String>, Vec<i32> = alloc::vec::Vec<i32>
```

(행 조회는 흉내만 냈으므로 `T::default()`가 만든 값이 그대로 돌아온다.)

함수 **안에서** `T::TABLE`과 `T::default()`를 불렀다. 인스턴스가 없는데 타입 파라미터의 상수와 생성 함수를 쓴 것이다. 이게 되는 이유는 release 빌드의 심볼 표에서 보인다.

```text
$ cargo build --release --bin g1_mono
$ nm -C target/release/g1_mono | grep find_by_id
00000001000010a0 t g1_mono::find_by_id::<g1_mono::User>
000000010000116c t g1_mono::find_by_id::<g1_mono::Order>
```

`find_by_id`가 **두 개** 있다. `User`용과 `Order`용이 따로 컴파일됐고, 각각의 안에서 `T::TABLE`은 `"users"`/`"orders"`라는 상수로, `T::default()`는 해당 타입의 `default` 호출로 이미 정해져 있다. (`#[inline(never)]`는 함수가 `main`에 인라인되어 심볼이 사라지지 않게 붙였다.) `type_name` 출력도 `Vec<String>`과 `Vec<i32>`를 서로 다른 타입으로 보여 준다.

### 1.2 Java: 함수는 하나, 타입 인자는 사라진다

같은 질문을 Java에 던져 보자.

```java
import java.util.ArrayList;
import java.util.List;

public class Erasure {
    static <T> T first(List<T> xs) {
        return xs.get(0);
    }

    public static void main(String[] args) {
        List<String> names = new ArrayList<>();
        List<Integer> ids = new ArrayList<>();
        System.out.println("same class = " + (names.getClass() == ids.getClass()));
        System.out.println(names.getClass().getName());

        // 타입 소거 때문에 컴파일러 경고만 내고 섞어 넣을 수 있다
        @SuppressWarnings({"unchecked", "rawtypes"})
        List raw = names;
        raw.add(42);
        System.out.println("size = " + names.size());
        try {
            String s = first(names); // 꺼낼 때 checkcast에서 실패
            System.out.println(s);
        } catch (ClassCastException e) {
            System.out.println("ClassCastException: " + e.getMessage());
        }
    }
}
```

```text
$ javac Erasure.java
Note: Erasure.java uses unchecked or unsafe operations.
Note: Recompile with -Xlint:unchecked for details.
$ java Erasure
same class = true
java.util.ArrayList
size = 1
ClassCastException: class java.lang.Integer cannot be cast to class java.lang.String (java.lang.Integer and java.lang.String are in module java.base of loader 'bootstrap')
$ javap -s Erasure
(중략)
  static <T> T first(java.util.List<T>);
    descriptor: (Ljava/util/List;)Ljava/lang/Object;
```

- `List<String>`과 `List<Integer>`는 런타임에 같은 `ArrayList` 클래스다.
- `first`의 디스크립터는 `(List)Object` 하나다. 호출하는 쪽이 꺼낸 값을 `String`으로 `checkcast`하고, 거기서 `ClassCastException`이 났다. 원시 타입(raw type)을 거쳐 `Integer`를 넣은 시점이 아니라 **꺼내는 시점**에 터진다.
- 그래서 Java 제네릭 메서드 안에서는 `new T()`, `T.class`, `T`의 static 메서드 호출이 불가능하다. 런타임에 `T`가 무엇인지 알 방법이 없다. Spring Data가 `JpaRepository<User, Long>`의 엔티티 타입을 알아내려고 클래스 파일의 `Signature` 속성(`javap -v`로 보면 `first`에 `<T:Ljava/lang/Object;>(Ljava/util/List<TT;>;)TT;`로 남아 있는 제네릭 정보)을 리플렉션으로 읽는 것도 이 때문이다.

| | Rust 제네릭 | Java 제네릭 |
|---|---|---|
| 컴파일 결과 | 사용된 타입마다 별도 함수 | 함수 하나, 타입 인자 소거 |
| 제네릭 안에서 `T`의 상수·생성자·정적 함수 | 가능 (`T::TABLE`, `T::default()`) | 불가 (`Class<T>`를 인자로 받아 리플렉션) |
| 잘못된 타입이 섞이면 | 컴파일 에러 (우회할 raw type이 없음) | 경고 후 런타임 `ClassCastException` |
| 비용 | 바이너리 크기·컴파일 시간 | 박싱, 캐스트 |

단형화의 비용은 코드 크기다. 제네릭 함수가 크고 쓰이는 타입이 많으면 바이너리와 컴파일 시간이 늘어난다. 표준 라이브러리도 이를 피하려고 `fn read_to_string<P: AsRef<Path>>(path: P)`처럼 바깥만 제네릭으로 두고 `path.as_ref()`로 바꾼 뒤 비제네릭 내부 함수를 부르는 기법을 쓴다.

---

## 2. dyn Trait의 정체: fat pointer와 vtable

`dyn Trait`은 "이 트레이트를 구현한 어떤 타입"이다. 구체 타입을 모르니 크기도 모른다(`?Sized`). 그래서 언제나 포인터 뒤에 둔다. `&dyn Trait`, `Box<dyn Trait>`, `Arc<dyn Trait>`처럼.

```rust
use std::any::Any;
use std::mem::size_of;

trait Notifier {
    fn send(&self, msg: &str) -> String;
}

struct Email {
    to: String,
}
struct Slack;

impl Notifier for Email {
    fn send(&self, msg: &str) -> String {
        format!("email to {}: {msg}", self.to)
    }
}

impl Notifier for Slack {
    fn send(&self, msg: &str) -> String {
        format!("slack: {msg}")
    }
}

fn main() {
    println!("&Email            = {} bytes", size_of::<&Email>());
    println!("&dyn Notifier     = {} bytes", size_of::<&dyn Notifier>());
    println!("Box<dyn Notifier> = {} bytes", size_of::<Box<dyn Notifier>>());
    println!("&[u8]             = {} bytes", size_of::<&[u8]>());

    let e = Email { to: "ops@example.com".into() };
    let n: &dyn Notifier = &e;
    // fat pointer의 두 번째 칸(메타데이터)이 vtable을 가리킨다. 값의 크기·정렬도 vtable에 있다
    println!("size_of_val(n) = {}, size_of::<Email>() = {}", size_of_val(n), size_of::<Email>());
    println!("{}", n.send("deploy done"));

    // Any로 다운캐스트: 'static 타입만, 정확히 그 타입일 때만 성공한다
    let items: Vec<Box<dyn Any>> = vec![Box::new(Email { to: "a@example.com".into() }), Box::new(Slack), Box::new(42u32)];
    for item in &items {
        if let Some(email) = item.downcast_ref::<Email>() {
            println!("Email -> {}", email.to);
        } else if item.is::<Slack>() {
            println!("Slack");
        } else {
            println!("unknown");
        }
    }
}
```

```text
&Email            = 8 bytes
&dyn Notifier     = 16 bytes
Box<dyn Notifier> = 16 bytes
&[u8]             = 16 bytes
size_of_val(n) = 24, size_of::<Email>() = 24
email to ops@example.com: deploy done
Email -> a@example.com
Slack
unknown
```

- `&Email`은 8바이트지만 `&dyn Notifier`와 `Box<dyn Notifier>`는 16바이트다. **데이터 포인터 + vtable 포인터**로 된 fat pointer다. 슬라이스 `&[u8]`도 (포인터, 길이)라 16바이트다. 둘 다 "크기를 모르는 대상을 가리키는 포인터는 메타데이터를 하나 더 들고 다닌다"는 같은 규칙이다.
- `size_of_val(n)`이 구체 타입 `Email`의 크기 24를 돌려줬다. vtable에 메서드 포인터뿐 아니라 drop 함수, 크기, 정렬이 들어 있어서다(배치는 rustc 구현 세부이고 명세가 보장하지 않는다).
- Java에서 객체 헤더가 클래스 포인터를 들고 있는 것과 대비된다. **Java는 vtable 위치를 객체가 들고 있고, Rust는 포인터가 들고 있다.** 그래서 Rust의 `Email` 값 자체에는 헤더가 없고, 같은 값을 `&Email`로도 `&dyn Notifier`로도 가리킬 수 있다.
- `Any`는 Java의 `instanceof` + 캐스트에 해당한다. 단 `'static` 타입에만 쓸 수 있고, 트레이트 객체에서 다른 트레이트로 캐스트하는 기능은 없다. 다운캐스트가 자주 필요하면 enum으로 모델링할 수 있는지 먼저 본다.

---

## 3. dyn 호환성(객체 안전성): 모든 트레이트가 dyn이 되지는 않는다

Java에서는 어떤 인터페이스든 변수 타입으로 쓸 수 있다. Rust에서는 vtable을 만들 수 있는 트레이트만 `dyn`으로 쓸 수 있다. 예전 이름은 **object safety**, 지금 컴파일러와 Reference는 **dyn compatibility**라고 부른다.

```rust
trait Codec {
    fn name(&self) -> String;
    fn decode<T: std::str::FromStr>(&self, raw: &str) -> Option<T>;
    fn duplicate(&self) -> Self;
}

// struct Json; impl Codec for Json { ... } (생략)

fn main() {
    let codecs: Vec<Box<dyn Codec>> = vec![Box::new(Json)];
    println!("{}", codecs[0].name());
}
```

```text
error[E0038]: the trait `Codec` is not dyn compatible
  --> e0038.rs:22:29
   |
22 |     let codecs: Vec<Box<dyn Codec>> = vec![Box::new(Json)];
   |                             ^^^^^ `Codec` is not dyn compatible
   |
note: for a trait to be dyn compatible it needs to allow building a vtable
(중략)
  --> e0038.rs:3:8
   |
 1 | trait Codec {
   |       ----- this trait is not dyn compatible...
 2 |     fn name(&self) -> String;
 3 |     fn decode<T: std::str::FromStr>(&self, raw: &str) -> Option<T>;
   |        ^^^^^^ ...because method `decode` has generic type parameters
 4 |     fn duplicate(&self) -> Self;
   |                            ^^^^ ...because method `duplicate` references the `Self` type in its return type
(중략)
```

이유는 1절과 2절을 합치면 나온다.

- **제네릭 메서드(`decode<T>`)**: 단형화는 `T`마다 함수를 새로 만든다. vtable은 고정된 크기의 함수 포인터 표인데, 어떤 `T`로 불릴지 미리 알 수 없으니 칸을 정할 수 없다.
- **`Self`를 반환(`duplicate`)**: `dyn Codec`으로 부르는 쪽은 `Self`가 무슨 타입인지, 크기가 얼마인지 모른다. 반환값을 담을 자리를 만들 수 없다.

이 밖에 `Self: Sized`를 상위 트레이트로 요구하는 트레이트, `self`를 받지 않는 연관 함수(`fn new() -> Self`), 연관 상수가 있는 트레이트도 dyn 호환이 아니다. 정확한 목록은 [Reference의 dyn compatibility 절](https://doc.rust-lang.org/reference/items/traits.html#dyn-compatibility)에 있다. 1절의 `Entity`는 `Default`(= `fn default() -> Self`)를 상위 트레이트로 두고 연관 상수도 있으므로 `dyn Entity`로는 쓸 수 없다. 제네릭으로만 쓰도록 설계된 트레이트다.

### 3.1 고치는 두 가지 패턴

```rust
trait Codec {
    fn name(&self) -> String;

    // where Self: Sized를 붙인 메서드는 vtable에서 빠진다. dyn Codec으로는 못 부르지만 트레이트는 dyn 호환이 된다
    fn decode<T: std::str::FromStr>(&self, raw: &str) -> Option<T>
    where
        Self: Sized,
    {
        raw.parse().ok()
    }

    // Clone은 Self를 반환하므로 dyn 호환이 아니다. Box<dyn Codec>을 반환하는 메서드로 대신한다
    fn clone_box(&self) -> Box<dyn Codec>;
}

#[derive(Clone)]
struct Json;

#[derive(Clone)]
struct Csv {
    sep: char,
}

impl Codec for Json {
    fn name(&self) -> String {
        "json".into()
    }
    fn clone_box(&self) -> Box<dyn Codec> {
        Box::new(self.clone())
    }
}

impl Codec for Csv {
    fn name(&self) -> String {
        format!("csv({})", self.sep)
    }
    fn clone_box(&self) -> Box<dyn Codec> {
        Box::new(self.clone())
    }
}

impl Clone for Box<dyn Codec> {
    fn clone(&self) -> Self {
        self.clone_box()
    }
}

fn main() {
    let codecs: Vec<Box<dyn Codec>> = vec![Box::new(Json), Box::new(Csv { sep: ';' })];
    let copied = codecs.clone(); // Vec<Box<dyn Codec>>도 clone할 수 있다
    let names: Vec<String> = copied.iter().map(|c| c.name()).collect();
    println!("{names:?}");

    // 구체 타입으로는 제네릭 메서드를 그대로 쓴다
    let port: Option<u16> = Json.decode("8080");
    println!("decode = {port:?}");
}
```

```text
["json", "csv(;)"]
decode = Some(8080)
```

1. **`where Self: Sized`로 메서드를 vtable에서 빼기.** `dyn Codec`은 크기를 모르는(`!Sized`) 타입이므로 이 메서드를 부를 수 없고, 대신 트레이트 전체는 dyn 호환이 된다. 구체 타입(`Json.decode(...)`)으로는 여전히 쓸 수 있다. `Box<dyn Codec>`에서 부르려 하면 이렇게 막힌다.

   ```text
   error: the `decode` method cannot be invoked on a trait object
     --> e_dyn_generic_call.rs:21:31
      |
    5 |         Self: Sized,
      |               ----- this has a `Sized` requirement
   ...
   21 |     let port: Option<u16> = c.decode("8080");
      |                               ^^^^^^
   ```

2. **`clone_box` 패턴.** `Clone::clone`은 `Self`를 반환하므로 `dyn Codec: Clone`을 요구할 수 없다. 대신 `Box<dyn Codec>`을 반환하는 메서드를 트레이트에 두고, `impl Clone for Box<dyn Codec>`에서 그것을 부른다. 이러면 `Vec<Box<dyn Codec>>`에 `.clone()`이 생긴다. 구현마다 같은 `clone_box`를 쓰는 반복은 `dyn-clone` 크레이트가 줄여 준다.

Java에는 이 개념이 없다. 모든 메서드가 가상 호출이고, 제네릭 메서드도 소거된 하나의 메서드라 vtable 칸이 하나면 충분하기 때문이다. Rust에서 플러그인처럼 `dyn`으로 쓸 트레이트를 설계한다면, 제네릭 메서드와 `Self` 반환을 처음부터 피하거나 `where Self: Sized`로 분리해 두는 것이 좋다.

> async 메서드도 비슷한 문제가 있다. 트레이트의 `async fn`(Rust 1.75부터)은 메서드마다 고유한 future 타입을 반환하므로 그대로는 dyn 호환이 아니다. `dyn`이 필요하면 [async/await와 Tokio](/2026/12/07/rust-async-tokio/#11-pin-왜-필요하고-어디서-마주치나)에서 본 `Pin<Box<dyn Future<Output = T> + Send>>`를 반환하도록 바꾸거나 `async-trait` 크레이트를 쓴다.

---

## 4. 연관 타입 vs 제네릭 파라미터

트레이트에 타입을 매개변수로 넣는 방법은 둘이다. `trait Repository { type Id; }`(연관 타입)와 `trait Render<Format>`(제네릭 파라미터). 기준은 하나다. **한 구현 타입에 대해 그 타입이 하나로 정해지는가, 여럿일 수 있는가.**

{% raw %}
```rust
use std::collections::HashMap;

// 연관 타입: 구현 타입 하나가 Id와 Entity를 "하나로" 정한다
trait Repository {
    type Id;
    type Entity;
    fn find(&self, id: &Self::Id) -> Option<&Self::Entity>;
}

#[derive(Debug)]
struct User {
    name: String,
}

struct UserRepo {
    rows: HashMap<u64, User>,
}

impl Repository for UserRepo {
    type Id = u64;
    type Entity = User;
    fn find(&self, id: &u64) -> Option<&User> {
        self.rows.get(id)
    }
}

// 연관 타입 덕분에 호출하는 쪽은 R 하나만 받으면 된다. Id, Entity는 R에서 따라 나온다
fn find_or_log<R>(repo: &R, id: R::Id) -> Option<&R::Entity>
where
    R: Repository,
    R::Id: std::fmt::Debug,
{
    let found = repo.find(&id);
    if found.is_none() {
        println!("  not found: {id:?}");
    }
    found
}

// 제네릭 파라미터: 한 타입이 여러 번 구현할 수 있다 (From<T>처럼)
trait Render<Format> {
    fn render(&self) -> String;
}

struct Json;
struct Csv;

impl Render<Json> for User {
    fn render(&self) -> String {
        format!("{{\"name\":\"{}\"}}", self.name)
    }
}

impl Render<Csv> for User {
    fn render(&self) -> String {
        format!("name\n{}", self.name)
    }
}

fn main() {
    let repo = UserRepo { rows: HashMap::from([(1, User { name: "kim".into() })]) };
    println!("{:?}", find_or_log(&repo, 1));
    println!("{:?}", find_or_log(&repo, 2));

    let u = User { name: "lee".into() };
    // 어느 구현인지 호출하는 쪽이 골라야 한다
    println!("{}", <User as Render<Json>>::render(&u));
    println!("{}", Render::<Csv>::render(&u));
}
```
{% endraw %}

```text
Some(User { name: "kim" })
  not found: 2
None
{"name":"lee"}
name
lee
```

- `UserRepo`의 `Id`는 `u64` 하나뿐이다. 그래서 연관 타입으로 두면 `find_or_log<R>`처럼 **타입 파라미터 하나**로 충분하고, `R::Id`, `R::Entity`가 따라 나온다. 표준 라이브러리의 `Iterator::Item`, `Deref::Target`, `Future::Output`이 모두 이 경우다.
- `User`는 JSON으로도 CSV로도 렌더링될 수 있다. 같은 트레이트를 **여러 번** 구현해야 하므로 제네릭 파라미터다. `From<T>`, `Add<Rhs>`, `PartialEq<Rhs>`가 이 경우다.
- 대가는 호출하는 쪽의 모호함이다. `User.render()`만 쓰면 어느 구현인지 고를 수 없다.

```text
error[E0283]: type annotations needed
  --> e0283_render.rs:22:25
   |
22 |     println!("{}", User.render());
   |                         ^^^^^^
   |
note: multiple `impl`s satisfying `User: Render<_>` found
(중략)
help: try using a fully qualified path to specify the expected types
```

그래서 예제에서는 `<User as Render<Json>>::render(&u)`(완전 한정 경로)나 `Render::<Csv>::render(&u)`로 골랐다.

Java로 같은 저장소를 쓰면 `interface Repository<T, ID>`가 된다. Spring Data의 `JpaRepository<User, Long>`이 그 모양이다. Java에는 연관 타입이 없어서 "한 구현에 하나로 정해지는 타입"도 제네릭 파라미터로 적고, 그 저장소를 받는 메서드는 `<R extends Repository<T, ID>, T, ID>`처럼 파라미터를 전부 늘어놓아야 한다. Rust의 연관 타입은 그 중복을 구현 쪽으로 옮긴 것이다.

---

## 5. impl Trait 다시 보기

`impl Trait`은 위치에 따라 뜻이 다르다.

- **인자 위치** `fn f(x: impl Display)`: `fn f<T: Display>(x: T)`의 축약이다. 단 이름 없는 타입 파라미터라서 호출하는 쪽이 `f::<String>(...)`처럼 turbofish로 지정할 수 없다.
- **반환 위치** `fn f() -> impl Display`: "구체 타입 **하나**를 숨긴다". 정적 디스패치이고 할당도 없다. 이터레이터 체인이나 클로저처럼 이름을 적을 수 없는 타입을 반환할 때 쓴다([이터레이터와 클로저](/2026/12/07/rust-iterators-closures/#4-클로저-반환하기-impl-fn과-boxdyn-fn)).

반환 위치에서 Java 습관대로 "인터페이스 타입을 반환하니까 아무 구현이나 돌려줘도 된다"고 생각하면 막힌다.

```rust
use std::fmt::Display;

fn label(verbose: bool) -> impl Display {
    if verbose {
        String::from("order #42 (paid)")
    } else {
        42
    }
}
```

```text
error[E0308]: `if` and `else` have incompatible types
 --> e_impl_two.rs:7:9
  |
4 | /     if verbose {
5 | |         String::from("order #42 (paid)")
  | |         -------------------------------- expected because of this
6 | |     } else {
7 | |         42
  | |         ^^ expected `String`, found integer
8 | |     }
  | |_____- `if` and `else` have incompatible types
  |
help: you could change the return type to be a boxed trait object
(중략)
3 + fn label(verbose: bool) -> Box<dyn Display> {
(중략)
help: try using a conversion method
(중략)
7 |         42.to_string()
```

`impl Display`은 "`Display`인 무언가"가 아니라 "컴파일러는 알고 호출자에게는 숨긴 **한** 타입"이다. 분기마다 타입이 다르면 컴파일러가 제안하듯 `Box<dyn Display>`로 바꾸거나, 같은 타입으로 맞추거나(`42.to_string()`), 두 경우를 enum으로 감싼다. Java의 `Display label(...)` 반환 타입에 해당하는 것은 `impl Display`가 아니라 `Box<dyn Display>`다.

Rust 1.75부터는 트레이트 메서드도 `fn ids(&self) -> impl Iterator<Item = u64>;`처럼 반환 위치 `impl Trait`을 쓸 수 있다(RPITIT). 다만 구현마다 반환 타입이 달라지므로 3절과 같은 이유로 그 메서드가 있는 트레이트는 dyn 호환이 아니다.

---

## 6. 블랭킷 impl: 조건을 만족하는 모든 타입에 구현하기

**블랭킷 impl**은 `impl<T: Bound> Trait for T`처럼 타입 파라미터 전체에 트레이트를 구현하는 것이다. [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#6-자주-쓰는-표준-트레이트)에서 "`From`만 구현하면 `Into`가 따라온다"고 했던 것이 표준 라이브러리의 블랭킷 impl(`impl<T, U: From<T>> Into<U> for T`) 덕분이다. 직접 만들면 기존 타입에 메서드를 붙이는 **확장 트레이트**가 된다.

```rust
use std::fmt::Display;
use std::time::Duration;

// 확장 트레이트 + 블랭킷 impl: Display를 구현한 "모든" 타입에 메서드를 붙인다
trait LogExt {
    fn log_line(&self, level: &str) -> String;
}

impl<T: Display + ?Sized> LogExt for T {
    fn log_line(&self, level: &str) -> String {
        format!("[{level}] {self}")
    }
}

// 다른 트레이트를 조건으로 기능을 덧붙이는 블랭킷 impl
trait Retryable {
    fn max_attempts(&self) -> u32;
}

trait Backoff {
    fn delays(&self) -> Vec<Duration>;
}

impl<T: Retryable> Backoff for T {
    fn delays(&self) -> Vec<Duration> {
        (0..self.max_attempts()).map(|n| Duration::from_millis(100 * 2u64.pow(n))).collect()
    }
}

struct PaymentCall;
impl Retryable for PaymentCall {
    fn max_attempts(&self) -> u32 {
        3
    }
}

fn main() {
    println!("{}", "server started".log_line("INFO"));
    println!("{}", 404.log_line("WARN"));
    println!("{}", String::from("disk full").log_line("ERROR"));
    println!("{:?}", PaymentCall.delays());

    // 표준 라이브러리의 블랭킷 impl: impl<T: Display + ?Sized> ToString for T
    let s: String = 3.5.to_string();
    println!("{s}");
}
```

```text
[INFO] server started
[WARN] 404
[ERROR] disk full
[100ms, 200ms, 400ms]
3.5
```

- `impl<T: Display + ?Sized> LogExt for T` 한 줄로 `&str`, 정수, `String`, 그리고 앞으로 `Display`를 구현할 내 타입까지 전부 `log_line`을 얻었다. `?Sized`는 `str`처럼 크기를 모르는 타입도 포함하라는 뜻이다(없으면 `"...".log_line`의 `str`이 빠진다).
- `Backoff`는 `Retryable`만 구현하면 공짜로 따라온다. 트레이트 사이의 "A면 B도 된다"는 관계를 코드로 적은 것이다.
- `to_string()`도 같은 구조다. `ToString`을 직접 구현하지 않고 `Display`를 구현하는 것이 관례인 이유다.

Kotlin 개발자라면 확장 함수 `fun <T> T.logLine(level: String)`과 비슷하다고 느낄 것이다. 차이는 Kotlin 확장 함수가 정적으로 해석되는 문법 설탕이라 인터페이스를 구현하게 만들지는 못하는 반면, Rust의 블랭킷 impl은 실제로 트레이트를 구현하므로 `T: Backoff` 바운드를 만족시킨다는 점이다. Java에는 대응하는 기능이 없고, 유틸리티 static 메서드나 디폴트 메서드로 흉내 낸다.

### 6.1 대가: 겹치는 구현은 금지된다

블랭킷 impl을 두면 그 범위 안의 타입에 따로 구현할 수 없다.

```rust
impl<T: Display> LogExt for T { /* ... */ }

impl LogExt for i32 { /* 정수만 다르게 찍고 싶다 */ }
```

```text
error[E0119]: conflicting implementations of trait `LogExt` for type `i32`
  --> e0119.rs:13:1
   |
 7 | impl<T: Display> LogExt for T {
   | ----------------------------- first implementation here
...
13 | impl LogExt for i32 {
   | ^^^^^^^^^^^^^^^^^^^ conflicting implementation for `i32`
```

`i32`는 `Display`이므로 두 구현이 겹친다. Rust는 어떤 타입에 대해 트레이트 구현이 **많아야 하나**여야 한다는 규칙(coherence)을 지킨다. Java라면 오버로딩 해석이나 상속 순서로 "더 구체적인 것"을 고르겠지만, Rust의 stable 컴파일러는 겹침 자체를 허용하지 않는다(더 구체적인 구현을 고르는 specialization은 아직 nightly 기능이다). 그래서 라이브러리의 블랭킷 impl은 신중하게 추가된다. 나중에 추가하면 사용자 코드의 기존 구현과 충돌할 수 있기 때문이다.

---

## 7. 고아 규칙: 남의 트레이트를 남의 타입에

바이트 배열을 16진수로 찍고 싶어 `Vec<u8>`에 `Display`를 구현해 보자.

```rust
use std::fmt;

impl fmt::Display for Vec<u8> {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        for b in self {
            write!(f, "{b:02x}")?;
        }
        Ok(())
    }
}
```

```text
error[E0117]: only traits defined in the current crate can be implemented for types defined outside of the crate
 --> e0117.rs:3:1
  |
3 | impl fmt::Display for Vec<u8> {
  | ^^^^^^^^^^^^^^^^^^^^^^-------
  |                       |
  |                       `Vec` is not defined in the current crate
  |
  = note: impl doesn't have any local type before any uncovered type parameters
  = note: for more information see https://doc.rust-lang.org/reference/items/implementations.html#orphan-rules
  = note: define and implement a trait or new type instead
```

**고아 규칙(orphan rule)**: `impl Trait for Type`을 쓰려면 트레이트와 타입 중 적어도 하나가 내 크레이트에 있어야 한다(정확한 규칙은 제네릭 파라미터까지 따지는데, 메시지의 "local type before any uncovered type parameters"가 그 부분이다).

왜 이런 규칙이 있을까? 6.1절의 coherence 때문이다. 크레이트 A와 B가 각자 `impl Display for Vec<u8>`를 정의하고 내 프로그램이 둘 다 의존하면 어느 쪽을 쓸지 정할 수 없다. 고아 규칙은 "그 구현을 정의할 자격이 있는 크레이트는 트레이트 주인이나 타입 주인뿐"으로 정해 이런 충돌을 원천적으로 막는다. 덕분에 의존성을 추가했다고 기존 코드의 동작이 바뀌는 일이 없다.

Java로 치면 "내가 만들지 않은 `ArrayList`가 내가 만들지 않은 `Comparable`을 구현하게 만들 수 없다"와 같은데, Java에서는 애초에 기존 클래스에 인터페이스를 덧붙일 방법이 없으니 의식할 일이 없었다. Rust는 내 트레이트를 남의 타입에(6절의 `LogExt for i32`), 남의 트레이트를 내 타입에(`Display for Money`) 구현하는 것은 허용하고, 둘 다 남의 것일 때만 막는다. 그 마지막 경우의 표준 해법이 컴파일러 note가 말하는 newtype이다.

---

## 8. newtype: 고아 규칙 우회와 타입 안전성

newtype은 필드 하나짜리 튜플 구조체다. 세 가지 일을 한다.

```rust
use std::fmt;
use std::mem::size_of;

// 1) 고아 규칙 우회: 외부 트레이트(Display)를 외부 타입(Vec<u8>)에 직접 구현할 수 없으니 감싼다
struct Hex(Vec<u8>);

impl fmt::Display for Hex {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        for b in &self.0 {
            write!(f, "{b:02x}")?;
        }
        Ok(())
    }
}

// 2) 검증된 값만 존재하게 만들기: 생성자를 하나로 제한한다
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Email(String);

impl Email {
    pub fn parse(raw: &str) -> Result<Email, String> {
        let raw = raw.trim();
        match raw.split_once('@') {
            Some((local, domain)) if !local.is_empty() && domain.contains('.') => Ok(Email(raw.to_lowercase())),
            _ => Err(format!("invalid email: {raw:?}")),
        }
    }
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

// 3) 단위 혼동 막기
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd)]
struct Millis(u64);
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd)]
struct Bytes(u64);

fn set_timeout(t: Millis) -> String {
    format!("timeout = {}ms", t.0)
}

fn main() {
    println!("hex = {}", Hex(vec![0xde, 0xad, 0xbe, 0xef]));

    println!("{:?}", Email::parse(" Kim@Example.com "));
    println!("{:?}", Email::parse("not-an-email"));
    let e = Email::parse("lee@example.com").unwrap();
    println!("as_str = {}", e.as_str());

    println!("{}", set_timeout(Millis(3_000)));
    println!(
        "size_of: u64 = {}, Millis = {}, Vec<u8> = {}, Hex = {}",
        size_of::<u64>(),
        size_of::<Millis>(),
        size_of::<Vec<u8>>(),
        size_of::<Hex>()
    );
    let _ = Bytes(1);
}
```

```text
hex = deadbeef
Ok(Email("kim@example.com"))
Err("invalid email: \"not-an-email\"")
as_str = lee@example.com
timeout = 3000ms
size_of: u64 = 8, Millis = 8, Vec<u8> = 24, Hex = 24
```

1. **고아 규칙 우회.** `Hex`는 내 타입이므로 `Display`를 구현할 수 있다.
2. **검증된 값.** `Email`의 필드는 비공개이고 만드는 길은 `parse`뿐이다. 모듈 밖에서는 "`Email` 타입의 값이 있다 = 검증을 통과했다"가 성립한다. 함수가 `&str` 대신 `&Email`을 받으면 그 함수 안에서 다시 검증할 필요가 없다. 흔히 "parse, don't validate"라고 부르는 방식이다.
3. **단위 혼동 방지.** `Millis`와 `Bytes`는 둘 다 `u64`를 감쌌지만 서로 다른 타입이다.

```text
error[E0308]: mismatched types
  --> e0308_newtype.rs:10:17
   |
10 |     set_timeout(body_limit);
   |     ----------- ^^^^^^^^^^ expected `Millis`, found `Bytes`
   |     |
   |     arguments to this function are incorrect
```

크기 출력이 보여 주듯 newtype은 **감싼 타입과 크기가 같다.** 런타임 비용이 없는 타입 구분이다. FFI 경계처럼 메모리 배치까지 같다는 보장이 필요하면 `#[repr(transparent)]`를 붙인다. 여러 개를 찍어 내야 하면 [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/#22-ident로-타입-만들기-작은-dsl)의 `newtype!` 매크로처럼 만들 수 있다.

JVM에서는 사정이 다르다. Java에서 `record Millis(long value)`는 별도 객체라 헤더와 할당 비용이 붙고, 그래서 실무에서는 그냥 `long timeoutMillis`처럼 이름으로 구분하는 경우가 많다. Kotlin의 `@JvmInline value class Millis(val value: Long)`가 Rust newtype에 가장 가깝지만, 제네릭이나 nullable 위치에서는 박싱된다. Rust newtype은 어디서나 감싼 값 그대로다.

newtype의 단점은 감싼 타입의 메서드를 잃는다는 것이다. `Hex`에서 `len()`을 쓰려면 `self.0.len()`을 거치거나 필요한 메서드만 위임해야 한다. 이때 `Deref<Target = Vec<u8>>`로 전부 노출하고 싶어지는데, [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/#3-deref와-derefmut-포인터를-값처럼-쓰게-하는-트레이트)에서 말했듯 `Email`처럼 불변식을 지키는 타입이라면 `DerefMut`로 내부를 열어 주는 순간 검증이 무의미해진다. 필요한 것만 메서드로 노출한다.

---

## 9. 제네릭, dyn, enum: 무엇을 고를까

| 상황 | 선택 | Java/Kotlin에서 대응하는 것 |
|---|---|---|
| 기본. 호출 시점에 타입이 정해짐 | 제네릭 `<T: Trait>` / `impl Trait` | 제네릭 메서드 (런타임엔 소거) |
| 서로 다른 구현을 한 컬렉션에, 런타임에 선택 | `Box<dyn Trait>`, `Arc<dyn Trait>` | 인터페이스 타입 변수, `List<Notifier>` |
| 경우의 수가 닫혀 있음 | enum + `match` | sealed interface + `when`/switch 패턴 매칭 |
| 한 구현에 하나로 정해지는 타입 | 연관 타입 | 제네릭 파라미터 (`Repository<T, ID>`) |
| 기존 타입 전체에 기능 추가 | 확장 트레이트 + 블랭킷 impl | Kotlin 확장 함수, Java 유틸 static 메서드 |
| 남의 트레이트를 남의 타입에 | newtype | 래퍼/어댑터 클래스 |
| 원시 값 구분, 검증된 값 | newtype | Kotlin value class, Java record |

Spring 개발자에게 익숙한 "인터페이스를 주입받는" 구조는 Rust에서 두 방식으로 옮길 수 있다. `struct OrderService<R: OrderRepo> { repo: R }`처럼 제네릭으로 받으면 테스트에서는 가짜 구현을, 운영에서는 실제 구현을 넣은 **서로 다른 타입**이 단형화로 만들어진다. `struct OrderService { repo: Arc<dyn OrderRepo> }`로 받으면 런타임에 바꿔 끼우기 쉽고 타입 파라미터가 전염되지 않는 대신 vtable 호출이 붙는다. 웹 서버의 공유 상태처럼 여러 핸들러가 함께 쓰는 곳에서는 뒤쪽이 흔하다. [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)에서 실제 상태 구조를 볼 수 있다.

---

## 정리

- Rust 제네릭은 타입마다 함수를 새로 만든다. `nm`으로 보면 `find_by_id::<User>`와 `find_by_id::<Order>`가 따로 있다. 그래서 제네릭 안에서 `T::default()`, `T::CONST`를 쓸 수 있다. Java는 디스크립터가 `(List)Object` 하나로 소거되어 런타임에 `T`를 모르고, 잘못 섞인 값은 꺼낼 때 `ClassCastException`이 난다.
- `&dyn Trait`과 `Box<dyn Trait>`은 (데이터, vtable) 16바이트 fat pointer다. Java는 객체 헤더가, Rust는 포인터가 타입 정보를 들고 다닌다.
- 제네릭 메서드, `Self` 반환, `self` 없는 연관 함수가 있으면 dyn 호환이 아니다(E0038). `where Self: Sized`로 메서드를 빼거나 `clone_box` 패턴으로 바꾼다.
- 구현 하나에 하나로 정해지는 타입은 연관 타입, 여러 번 구현할 수 있어야 하면 제네릭 파라미터. 후자는 호출 쪽에서 완전 한정 경로가 필요할 수 있다(E0283).
- 반환 위치 `impl Trait`은 숨긴 **한** 타입이다. 분기마다 다른 타입이면 `Box<dyn Trait>`이나 enum.
- 블랭킷 impl로 조건을 만족하는 모든 타입에 트레이트를 구현한다. 겹치는 구현은 E0119로 금지된다.
- 트레이트와 타입이 둘 다 남의 것이면 구현할 수 없다(고아 규칙, E0117). newtype으로 감싸면 되고, newtype은 크기 비용 없이 검증된 값과 단위 구분까지 준다.

이 시리즈의 다른 글로 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/), [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/), [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/), [이터레이터와 클로저](/2026/12/07/rust-iterators-closures/), [async/await와 Tokio](/2026/12/07/rust-async-tokio/), [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/), [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/), [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)가 있다.

## 참고 자료

- [The Rust Programming Language, 10장 Generic Types, Traits, and Lifetimes](https://doc.rust-lang.org/book/ch10-00-generics.html)
- [The Rust Programming Language, 18.2 Using Trait Objects](https://doc.rust-lang.org/book/ch18-02-trait-objects.html)
- [The Rust Programming Language, 20.2 Advanced Traits (연관 타입, newtype)](https://doc.rust-lang.org/book/ch20-02-advanced-traits.html)
- [The Rust Reference, Traits: dyn compatibility](https://doc.rust-lang.org/reference/items/traits.html#dyn-compatibility)
- [The Rust Reference, Implementations: orphan rules](https://doc.rust-lang.org/reference/items/implementations.html#orphan-rules)
- [Java Language Specification §4.6 Type Erasure](https://docs.oracle.com/javase/specs/jls/se17/html/jls-4.html#jls-4.6)
