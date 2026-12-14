---
title: "Rust 스마트 포인터와 내부 가변성: Box, Rc, RefCell, Arc"
subtitle: "Deref와 Drop으로 만드는 포인터, Weak로 끊는 순환, Cell·RefCell·OnceCell, RwLock·Arc::make_mut, Java 참조·GC·WeakReference와 비교"
layout: post
date: "2026-12-10"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, smart pointer, box, rc, weak, refcell, cell, oncecell, arc, mutex, rwlock, lazylock, deref, drop, reference cycle, memory leak, java, weakreference, gc"
description: "Java/Kotlin 개발자를 위한 Rust 스마트 포인터 심화. Box가 필요한 재귀 타입, Deref·DerefMut와 deref coercion, Drop 순서, Rc와 Weak로 만드는 트리, Rc 순환 참조 누수, Cell·RefCell·OnceCell 내부 가변성과 재진입 panic, Arc·RwLock·Atomic·LazyLock·Arc::make_mut를 Java 참조·GC·WeakReference와 비교하며 실행한 예제로 설명합니다."
series: "Rust 마스터"
series_order: 7
tags:
  - Rust
  - Smart Pointer
  - Memory
  - Concurrency
  - Java
categories:
  - rust
---

## 들어가며

Java에서 객체 변수는 전부 참조이고, 몇 군데에 나눠 주든 GC가 도달 가능성을 따져 치운다.

Rust에는 "그냥 참조"가 없다. 값은 주인이 하나이고, 빌린 참조(`&T`)는 주인보다 오래 살 수 없다. 이 규칙만으로 표현하기 어려운 구조, 즉 힙에 두어야 하는 값, 여러 곳이 함께 소유하는 값, `&`로 받았는데 고쳐야 하는 값을 위해 **스마트 포인터**가 있다. 이 글은 각 타입이 무엇을 대가로 무엇을 주는지 정리한다.

기본 소개는 이미 했다. [라이프타임과 트레이트의 스마트 포인터 절](/2026/12/07/rust-lifetimes-traits/#7-스마트-포인터-box-rc-refcell-arc-mutex)에 다섯 타입의 비교표와 RefCell 이중 빌림 panic이, [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#7-arcmutex-공유-상태)에 `Arc<Mutex<T>>` 카운터와 Rc가 Send가 아닌 이유가 있다. 이 글은 그 표를 다시 그리지 않고, Deref와 Drop, Weak와 순환 참조, Cell과 OnceCell, RwLock·LazyLock·copy-on-write처럼 앞 글에서 다루지 않은 내용에 집중한다.

**실행 환경:** `rustc 1.98.1`, edition 2024, aarch64-apple-darwin. 외부 크레이트는 쓰지 않았다. 모든 예제는 Cargo 프로젝트에서 `cargo run`으로 실행했고 `cargo clippy` 경고가 없는 것을 확인했다. 에러 예제는 `rustc --edition 2024`로 컴파일한 출력이며, 길면 `(중략)`으로 줄였다. 로컬 경로는 가렸고, panic 출력의 thread id는 실행할 때마다 바뀐다.

---

## 1. 스마트 포인터란 무엇인가

Rust에서 "스마트 포인터"는 언어 키워드가 아니라 관례적인 이름이다. 대개 다음 두 트레이트를 구현한 **소유 타입**을 가리킨다.

- **`Deref`(와 `DerefMut`)**: `*p`나 `p.method()`로 안의 값처럼 쓰게 해 준다.
- **`Drop`**: 스코프를 벗어날 때 정리 동작(메모리 해제, 카운트 감소, 잠금 해제)을 실행한다.

`String`과 `Vec<T>`도 이 조건을 만족하는 스마트 포인터다. 힙 버퍼를 소유하고, `&String`이 `&str`처럼 쓰이며, drop될 때 버퍼를 해제한다.

JVM과 나란히 놓으면 이렇다.

| | Java/Kotlin | Rust |
|---|---|---|
| 기본 참조 | 모든 객체 변수. 공유 가능, 수정 가능, GC가 수명 관리 | `&T`/`&mut T`. 빌린 것이고 주인보다 오래 못 산다 |
| 힙에 하나 두기 | `new` (항상 힙) | `Box<T>` |
| 여러 곳이 함께 소유 | 기본 동작 | `Rc<T>` (단일 스레드), `Arc<T>` (멀티 스레드) |
| 수거를 막지 않는 참조 | `WeakReference<T>` | `Weak<T>` |
| 공유하면서 수정 | 기본 동작 (스레드 안전은 개발자 몫) | `Cell`/`RefCell` (단일 스레드), `Mutex`/`RwLock`/Atomic (멀티 스레드) |
| 수거 방식 | 추적(tracing) GC. 순환도 수거 | 소유자 스코프 또는 참조 카운트. **순환은 수거 못 함** |

마지막 줄이 이 글의 중심 주제 중 하나다. 6절에서 직접 누수를 만들어 본다.

---

## 2. Box\<T\>: 힙에 값 하나

`Box<T>`는 값을 힙에 두고 그 포인터를 소유한다. 소유자는 하나이고, drop되면 힙 메모리도 해제된다. 추가 비용은 할당 한 번과 포인터 하나뿐이다. Java에서는 모든 객체가 이미 이 모양이라 따로 쓸 일이 없지만, Rust는 기본이 스택(또는 바깥 값 안에 인라인)이라 힙이 필요한 곳에서만 명시적으로 고른다.

### 2.1 재귀 타입에는 Box가 필요하다

수식 트리를 enum으로 만들면 바로 막힌다.

```rust
enum Expr {
    Num(i64),
    Add(Expr, Expr),
}
```

```text
error[E0072]: recursive type `Expr` has infinite size
(중략)
3 |     Add(Expr, Expr),
  |         ---- recursive without indirection
(중략)
help: insert some indirection (e.g., a `Box`, `Rc`, or `&`) to break the cycle
3 |     Add(Box<Expr>, Expr),
```

Rust는 컴파일할 때 모든 타입의 크기를 알아야 한다. `Expr`이 Expr 두 개를 **값으로** 품으면 크기가 무한해진다. Java의 `class Expr { Expr left; Expr right; }`가 문제없는 이유는 필드가 객체 자체가 아니라 참조이기 때문이다. Rust에서 같은 효과를 내려면 간접 참조를 넣는다. 컴파일러 제안은 첫 필드만 짚지만 두 필드 모두 `Box`로 감싼다.

```rust
use std::mem::size_of;

// 재귀 타입: 자기 자신을 직접 담으면 크기가 무한해진다. Box로 한 번 간접 참조한다
#[derive(Debug)]
enum Expr {
    Num(i64),
    Add(Box<Expr>, Box<Expr>),
    Mul(Box<Expr>, Box<Expr>),
}

fn eval(e: &Expr) -> i64 {
    match e {
        Expr::Num(n) => *n,
        Expr::Add(a, b) => eval(a) + eval(b),
        Expr::Mul(a, b) => eval(a) * eval(b),
    }
}

fn main() {
    // (1 + 2) * 10
    let e = Expr::Mul(
        Box::new(Expr::Add(Box::new(Expr::Num(1)), Box::new(Expr::Num(2)))),
        Box::new(Expr::Num(10)),
    );
    println!("eval = {}", eval(&e));

    println!("size_of::<Box<[u8; 4096]>>() = {}", size_of::<Box<[u8; 4096]>>());
    println!("size_of::<Option<Box<i64>>>() = {}", size_of::<Option<Box<i64>>>());
    println!("size_of::<Expr>() = {}", size_of::<Expr>());

    // 큰 값을 옮길 때: Box를 move하면 포인터 8바이트만 복사된다
    let big: Box<[u8; 4096]> = Box::new([7; 4096]);
    let moved = big;
    println!("moved[0] = {}", moved[0]);
}
```

```text
eval = 30
size_of::<Box<[u8; 4096]>>() = 8
size_of::<Option<Box<i64>>>() = 8
size_of::<Expr>() = 24
moved[0] = 7
```

- `Box<[u8; 4096]>`는 4KB를 가리키지만 자신은 포인터 8바이트다. move할 때 복사되는 것도 포인터뿐이다.
- `Option<Box<i64>>`도 8바이트다. `Box`는 null이 될 수 없으므로 컴파일러가 null 비트 패턴을 `None`으로 쓴다(niche 최적화). Java의 "null일 수 있는 참조"를 추가 비용 없이 타입으로 표현한 셈이다.
- Expr은 판별값과 Box 두 개를 합쳐 24바이트로 고정된다. `eval(a)`의 a는 `&Box<Expr>`인데 `&Expr` 자리에 그대로 넘어갔다. 다음 절의 deref coercion이다.

`Box`의 다른 큰 용도인 트레이트 객체(`Box<dyn Trait>`)의 vtable과 fat pointer 크기는 [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/)에서 잰다.

---

## 3. Deref와 DerefMut: 포인터를 값처럼 쓰게 하는 트레이트

`Box<String>`에 `len()`을 부르고 `&str` 인자 자리에 넘길 수 있는 것은 컴파일러 마법이 아니라 `Deref` 트레이트 덕분이다(Box 자신의 역참조만은 컴파일러에 내장되어 있다. 아래 1번 항목 참고). 직접 만들어 보면 어디서 무엇이 호출되는지 보인다.

```rust
use std::ops::{Deref, DerefMut};

/// 값을 감싸고, 쓰기 접근 횟수를 세고, 버려질 때 로그를 남기는 작은 스마트 포인터
struct Tracked<T> {
    name: &'static str,
    value: T,
    writes: u32,
}

impl<T> Deref for Tracked<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.value
    }
}

impl<T> DerefMut for Tracked<T> {
    fn deref_mut(&mut self) -> &mut T {
        self.writes += 1;
        &mut self.value
    }
}

impl<T> Drop for Tracked<T> {
    fn drop(&mut self) {
        println!("[drop] {} (writes = {})", self.name, self.writes);
    }
}

fn shout(s: &str) -> String {
    s.to_uppercase()
}

fn main() {
    let mut name = Tracked { name: "name", value: String::from("order"), writes: 0 };

    // 1) *로 역참조: *name == *Deref::deref(&name)
    println!("*name == \"order\": {}", *name == "order");

    // 2) 메서드 호출: Tracked에 len이 없으므로 String::len, 다시 str::len까지 찾아간다
    println!("len = {}", name.len());

    // 3) deref coercion: &Tracked<String> -> &String -> &str
    println!("shout = {}", shout(&name));

    // 4) DerefMut: &mut String이 필요한 메서드를 부르면 deref_mut이 호출된다
    name.push_str("-api");
    name.push('!');
    println!("name = {}", *name);
}
```

```text
*name == "order": true
len = 5
shout = ORDER
name = order-api!
[drop] name (writes = 2)
```

컴파일러가 `Deref`를 쓰는 곳은 세 군데다.

1. **`*p`**: `*Deref::deref(&p)`로 바뀐다. deref가 참조를 돌려주고 거기에 다시 `*`를 붙이는 구조라서 안의 값이 move되지는 않는다. 단 Box는 예외다. Box의 역참조는 컴파일러에 내장되어 있어서 다음처럼 쓰면 힙의 값이 밖으로 move되고 boxed는 더 쓸 수 없다.

   ```rust
   let s = *boxed; // Box<String> -> String
   ```
2. **메서드 호출**: `name.len()`에서 Tracked에 len이 없으면 한 번 역참조한 String, 두 번 역참조한 str 순서로 찾아간다. 이것을 auto-deref라고 한다.
3. **deref coercion**: `&Tracked<String>`을 `&str` 자리에 넘기면 컴파일러가 deref를 필요한 만큼 연쇄해 타입을 맞춘다. 가변 참조도 같고, 가변에서 불변으로의 변환은 되지만 그 반대는 안 된다.

마지막 출력의 `writes = 2`가 보여 주듯 `push_str`과 `push`가 각각 `deref_mut`을 불렀다. 이 변환은 전부 컴파일 시점에 정해지므로 런타임 비용은 일반 함수 호출(대개 인라인됨)뿐이다.

> 주의: `Deref`는 **포인터처럼 동작하는 타입**을 위한 것이다. `struct Admin(User)`에 `Deref<Target = User>`를 구현해 `User`의 메서드를 "상속"받는 식으로 쓰는 것은 흔한 안티패턴이다. newtype에 기능을 붙이는 방법은 [제네릭과 트레이트 객체 심화의 newtype 절](/2026/12/10/rust-generics-trait-objects/#8-newtype-고아-규칙-우회와-타입-안전성)에서 다룬다.

---

## 4. Drop 심화: 순서와 조기 해제

`Drop`이 스코프 끝에서 결정적으로 실행된다는 것과 Java의 try-with-resources와의 차이는 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/#4-drop과-raii-해제-시점이-코드에-보인다)에서 봤다. 여기서는 실무에서 헷갈리는 **순서**를 확인한다.

```rust
struct Noisy(&'static str);

impl Drop for Noisy {
    fn drop(&mut self) {
        println!("  drop {}", self.0);
    }
}

struct Request {
    _conn: Noisy,
    _span: Noisy,
}

fn main() {
    println!("1) 지역 변수는 선언의 역순:");
    {
        let _a = Noisy("a");
        let _b = Noisy("b");
        let _c = Noisy("c");
    }

    println!("2) 구조체 필드는 선언 순서대로:");
    {
        let _req = Request { _conn: Noisy("conn"), _span: Noisy("span") };
    }

    println!("3) std::mem::drop으로 일찍 버리기:");
    {
        let lock = Noisy("lock");
        drop(lock); // 소유권을 drop 함수로 넘긴다. 함수가 끝나며 해제된다
        println!("  lock 해제 후 남은 작업");
    }

    println!("4) _ 패턴은 바로 버린다:");
    {
        let _ = Noisy("underscore");
        let _named = Noisy("_named");
        println!("  블록 끝");
    }
}
```

```text
1) 지역 변수는 선언의 역순:
  drop c
  drop b
  drop a
2) 구조체 필드는 선언 순서대로:
  drop conn
  drop span
3) std::mem::drop으로 일찍 버리기:
  drop lock
  lock 해제 후 남은 작업
4) _ 패턴은 바로 버린다:
  drop underscore
  블록 끝
  drop _named
```

- **지역 변수는 역순**이다. 나중에 만든 값이 먼저 만든 값을 빌리고 있을 수 있으므로 늦게 만든 것부터 치운다. Java의 try-with-resources도 자원을 선언 역순으로 닫는다.
- **구조체 필드는 선언 순서**다. 순서가 중요하면(예: 커넥션보다 트랜잭션 핸들을 먼저 닫아야 할 때) 필드 선언 순서로 표현한다.
- **`drop(x)`**는 특별한 함수가 아니다. 표준 라이브러리 구현은 `pub fn drop<T>(_x: T) {}`, 즉 값을 받아서 아무것도 안 하고 끝나는 함수다. 소유권이 넘어갔다가 함수가 끝나며 해제된다. `MutexGuard`를 블록 중간에 놓아 주고 싶을 때 쓴다.
- **`let _ = 값`은 바인딩을 만들지 않으므로 즉시 drop된다.** `let _guard = mutex.lock()`과 `let _ = mutex.lock()`은 전혀 다르다. 뒤쪽은 잠금을 잡자마자 놓는다. 이름이 `_`로 시작하는 변수(`_named`)는 평범한 변수라 스코프 끝까지 산다.

`Drop::drop`을 직접 부르는 것(`c.drop()`)은 막혀 있다. 부르고 나서도 스코프 끝에서 또 불리면 이중 해제가 되기 때문이다. 컴파일하면 `error[E0040]: explicit use of destructor method`와 함께 `drop(c)`를 쓰라는 help가 나온다.

---

## 5. Rc\<T\>와 Weak\<T\>: 공유 소유와 약한 참조

`Rc<T>`는 참조 카운트로 소유자를 여럿 둔다. `Rc::clone`은 데이터를 복사하지 않고 강한 카운트(strong count)를 올리며, 마지막 `Rc`가 drop되면 값이 해제된다. 여기까지는 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#7-스마트-포인터-box-rc-refcell-arc-mutex)에서 봤다.

`Weak<T>`는 **카운트를 올리지 않는** 참조다. 값을 살려 두지 않으므로, 쓰기 전에 `upgrade()`로 "아직 살아 있으면 `Rc`를 달라"고 요청하고 `Option<Rc<T>>`를 받는다. 부모·자식이 서로를 가리키는 트리가 대표적인 용도다. 자식은 부모를 `Weak`로, 부모는 자식을 Rc로 들고 있게 한다.

```rust
use std::cell::RefCell;
use std::rc::{Rc, Weak};

#[derive(Debug)]
struct Category {
    name: String,
    parent: RefCell<Weak<Category>>,      // 부모는 빌려 보기만 한다 (약한 참조)
    children: RefCell<Vec<Rc<Category>>>, // 자식은 소유한다 (강한 참조)
}

impl Category {
    fn new(name: &str) -> Rc<Category> {
        Rc::new(Category {
            name: name.to_string(),
            parent: RefCell::new(Weak::new()),
            children: RefCell::new(Vec::new()),
        })
    }
}

fn add_child(parent: &Rc<Category>, child: &Rc<Category>) {
    *child.parent.borrow_mut() = Rc::downgrade(parent);
    parent.children.borrow_mut().push(Rc::clone(child));
}

fn path(c: &Category) -> String {
    match c.parent.borrow().upgrade() {
        Some(p) => format!("{} > {}", path(&p), c.name),
        None => c.name.clone(),
    }
}
```

drop 시점을 보여 주는 `Drop` 구현과 `main`이다.

```rust
// (앞 블록에 이어서)
impl Drop for Category {
    fn drop(&mut self) {
        println!("[drop] {}", self.name);
    }
}

fn main() {
    let keyboard = Category::new("keyboard");
    {
        let root = Category::new("electronics");
        let pc = Category::new("pc");
        add_child(&root, &pc);
        add_child(&pc, &keyboard);

        println!("path = {}", path(&keyboard));
        println!(
            "pc: strong = {}, weak = {}",
            Rc::strong_count(&pc),
            Rc::weak_count(&pc)
        );
        println!("root 스코프 끝");
    }
    // root가 사라지면 root를 소유한 곳이 없으므로 root -> pc가 연쇄적으로 drop된다
    println!("keyboard strong = {}", Rc::strong_count(&keyboard));
    let parent = keyboard.parent.borrow().upgrade().map(|p| p.name.clone());
    println!("keyboard.parent.upgrade() = {parent:?}");
    println!("path = {}", path(&keyboard));
}
```

```text
path = electronics > pc > keyboard
pc: strong = 2, weak = 1
root 스코프 끝
[drop] electronics
[drop] pc
keyboard strong = 1
keyboard.parent.upgrade() = None
path = keyboard
[drop] keyboard
```

읽어 볼 점:

- `pc`의 strong은 2다. 지역 변수 pc와 `root.children` 안의 `Rc`. weak 1은 `keyboard.parent`다.
- 안쪽 블록이 끝나면 `root`를 소유한 곳이 없어 `electronics`가 drop되고, 그 `children` 벡터가 drop되며 `pc`의 strong이 0이 되어 pc도 drop된다. `keyboard`는 바깥 변수가 아직 소유하므로 살아남는다.
- 부모가 사라진 뒤 `keyboard.parent.upgrade()`는 `None`이다. 매달린 포인터를 따라가는 대신 "이미 없다"는 답을 받는다.
- `parent`와 `children`이 `RefCell`에 들어 있는 이유는 `Rc`가 안의 값을 **공유 참조로만** 내주기 때문이다. `Rc<Category>`를 통해 필드를 바꾸려면 내부 가변성이 필요하다(7절).

### 5.1 Java의 WeakReference와 비교

| | Java `WeakReference<T>` | Rust `Weak<T>` |
|---|---|---|
| 꺼내기 | `get()`이 `null`일 수 있음 | `upgrade()`가 `Option<Rc<T>>` |
| 언제 비워지나 | GC가 약하게만 도달 가능하다고 판단한 **다음 GC 사이클 이후** | 마지막 강한 참조가 drop되는 **그 순간** |
| 주 용도 | 객체에 메타데이터 붙이기(`WeakHashMap`), 리스너 누수 방지. 메모리 압박 시 비우는 캐시는 `SoftReference` | 부모 포인터, 관찰자 목록, 순환 끊기 |

Java의 `WeakReference`는 "GC가 원할 때 치워도 된다"는 힌트에 가깝다. Rust의 `Weak`는 비워지는 시점이 결정적이라 **소유 관계의 방향을 표현하는 도구**로 쓴다. 메모리 압박에 반응하는 `SoftReference`에 해당하는 것은 표준 라이브러리에 없다.

---

## 6. 순환 참조: Rc로는 누수가 생긴다

JVM의 GC는 **루트에서 도달 가능한가**를 추적한다. A와 B가 서로를 가리켜도 루트에서 끊기면 둘 다 수거된다. 참조 카운트는 다르다. 서로를 가리키는 두 `Rc`는 카운트가 0이 되지 않는다.

```rust
use std::cell::RefCell;
use std::rc::Rc;

struct Session {
    id: &'static str,
    peer: RefCell<Option<Rc<Session>>>, // 강한 참조로 서로를 가리킨다
}

impl Drop for Session {
    fn drop(&mut self) {
        println!("[drop] session {}", self.id);
    }
}

fn make_pair(a_id: &'static str, b_id: &'static str, cycle: bool) -> Rc<Session> {
    let a = Rc::new(Session { id: a_id, peer: RefCell::new(None) });
    let b = Rc::new(Session { id: b_id, peer: RefCell::new(None) });
    *a.peer.borrow_mut() = Some(Rc::clone(&b));
    if cycle {
        *b.peer.borrow_mut() = Some(Rc::clone(&a)); // a -> b -> a
    }
    let (sa, sb) = (Rc::strong_count(&a), Rc::strong_count(&b));
    println!("{a_id}: strong = {sa}, {b_id}: strong = {sb}");
    a
}

fn main() {
    println!("1) 한쪽 방향만:");
    {
        let _a = make_pair("A", "B", false);
    }

    println!("2) 서로를 가리키면:");
    let weak_c = {
        let c = make_pair("C", "D", true);
        Rc::downgrade(&c)
    };
    // 스코프는 끝났지만 C와 D는 drop되지 않았다
    println!("C strong count after scope = {}", weak_c.strong_count());
    println!("main 끝");
}
```

```text
1) 한쪽 방향만:
A: strong = 1, B: strong = 2
[drop] session A
[drop] session B
2) 서로를 가리키면:
C: strong = 2, D: strong = 2
C strong count after scope = 1
main 끝
```

한쪽 방향일 때는 A가 drop되며 B의 카운트도 0이 되어 둘 다 정리됐다. 순환일 때는 지역 변수 c가 사라져도 D가 C를 붙잡고 있어 strong이 1로 남는다. **main이 끝날 때까지 C와 D의 drop 로그는 끝내 출력되지 않았다.** 메모리도, `Drop`에 걸어 둔 정리 작업(커넥션 반납, 파일 flush)도 실행되지 않는다.

이것이 컴파일 에러가 아니라는 점이 중요하다. Rust의 안전성 보장은 "해제된 메모리를 읽지 않는다"이지 "모든 메모리가 해제된다"가 아니다. `std::mem::forget`, `Box::leak`처럼 일부러 누수시키는 safe 함수도 있다.

### 6.1 순환을 피하는 방법

- **소유 방향을 정한다.** 트리라면 부모 → 자식은 `Rc`, 자식 → 부모는 `Weak`(5절). 위 `Session`이라면 둘 중 한쪽의 `peer`를 `Weak<Session>`으로 바꾸면 둘 다 정상적으로 drop된다.
- **그래프는 인덱스로 표현한다.** 노드를 `Vec<Node>`에 두고 간선은 `usize` 인덱스(또는 `slotmap` 같은 크레이트의 키)로 표현하면 포인터 순환 자체가 없다. Rust에서 그래프를 다룰 때 가장 흔한 방법이다.
- **수명이 같은 묶음은 한꺼번에 소유한다.** 요청 하나 동안만 쓰는 객체 그래프라면 아레나(`typed-arena`, `bumpalo` 등)에 할당하고 아레나째 버린다.

Java의 누수는 순환이 아니라 "아직 도달 가능한데 다시는 안 쓰는 객체"(static `Map`에 쌓이는 캐시, 해제하지 않은 리스너)다. 누수의 모양이 다를 뿐 두 언어 모두 생긴다.

---

## 7. 내부 가변성: &self로 값을 바꾸기

빌림 규칙은 "`&T`로는 바꿀 수 없다"이다. 그런데 공유 참조로만 접근할 수 있는 값을 바꿔야 하는 경우가 있다. `Rc` 안의 값, `&self` 메서드 안의 캐시나 통계, 트레이트가 `&self`로 정해 둔 메서드 안의 상태가 그렇다. 이를 위해 표준 라이브러리는 **내부 가변성(interior mutability)** 타입을 제공한다. 모두 `UnsafeCell<T>`이라는 기본 타입 위에 만들어져 있고, 빌림 규칙을 어떻게 지키는지(혹은 지키게 하는지)가 다르다.

| 타입 | 꺼내는 방법 | 규칙 검사 | 실패하면 |
|---|---|---|---|
| `Cell<T>` | `get`(`T: Copy`), `set`, `replace`, `take` | 참조를 내주지 않으므로 검사할 것이 없음 | 실패하지 않음 |
| `RefCell<T>` | `borrow()`, `borrow_mut()` | **런타임**에 빌림 카운트 검사 | panic (`try_borrow*`는 `Err`) |
| `OnceCell<T>` | `get_or_init`, `set` | 한 번만 쓰고 이후로는 읽기만 | `get_or_init`은 실패하지 않음, 이미 채워진 뒤의 `set`은 `Err` |

### 7.1 Cell, RefCell, OnceCell 함께 쓰기

조회 횟수와 캐시를 `&self` 메서드 안에서 갱신하는 저장소다.

```rust
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::HashMap;

/// &self 메서드 안에서 통계와 캐시를 갱신하는 저장소
struct UserRepo {
    rows: HashMap<u64, String>,
    lookups: Cell<u32>,                         // Copy 값: get/set으로 통째로 바꾼다
    cache: RefCell<HashMap<u64, String>>,       // 빌려서 안을 고친다 (런타임 검사)
    display_name: OnceCell<String>,             // 한 번만 초기화
}

impl UserRepo {
    fn find(&self, id: u64) -> Option<String> {
        self.lookups.set(self.lookups.get() + 1);
        if let Some(hit) = self.cache.borrow().get(&id) {
            return Some(format!("{hit} (cache)"));
        }
        let row = self.rows.get(&id)?.to_uppercase(); // 비싼 변환이라고 치자
        self.cache.borrow_mut().insert(id, row.clone());
        Some(row)
    }

    fn name(&self) -> &str {
        self.display_name.get_or_init(|| {
            println!("  (display_name 초기화)");
            format!("UserRepo[{} rows]", self.rows.len())
        })
    }
}

fn main() {
    let repo = UserRepo {
        rows: HashMap::from([(1, "kim".to_string()), (2, "lee".to_string())]),
        lookups: Cell::new(0),
        cache: RefCell::new(HashMap::new()),
        display_name: OnceCell::new(),
    };
    let r = &repo; // 불변 참조만 있어도
    println!("{:?}", r.find(1));
    println!("{:?}", r.find(1));
    println!("{:?}", r.find(9));
    println!("lookups = {}, cached = {}", r.lookups.get(), r.cache.borrow().len());
    println!("{}", r.name());
    println!("{}", r.name());
}
```

```text
Some("KIM")
Some("KIM (cache)")
None
lookups = 3, cached = 1
  (display_name 초기화)
UserRepo[2 rows]
UserRepo[2 rows]
```

- **`Cell`은 안의 값에 대한 참조를 절대 내주지 않는다.** 값을 통째로 복사해 꺼내거나(`get`), 통째로 바꿔 넣는다(`set`, `replace`). 참조가 없으니 빌림 충돌도 없고 런타임 검사 비용도 없다. 카운터나 플래그 같은 작은 `Copy` 값에 쓴다.
- **`RefCell`은 참조를 내주는 대신 런타임에 센다.** `borrow()`와 `borrow_mut()`는 가드(Ref, RefMut)를 돌려주고, 가드가 drop될 때 카운트가 내려간다. find의 `if let`에서 빌린 가드는 그 문장이 끝날 때 사라지므로 아래쪽 borrow_mut와 충돌하지 않는다.
- **`OnceCell`은 지연 초기화다.** 첫 호출에서만 클로저가 실행됐다. 한 번 쓴 뒤로는 바뀌지 않으므로 `&str`을 그대로 반환할 수 있다. `RefCell`이었다면 가드 때문에 이렇게 못 한다.

Java에는 이 구분이 없지만, Rust에서는 "`&self`인데 바뀌는 필드"가 타입에 드러나 구조체 정의만 보고도 숨은 상태를 안다.

### 7.2 RefCell의 진짜 함정: 빌린 채로 콜백 부르기

`borrow_mut()`를 두 줄 연달아 부르는 panic은 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/#7-스마트-포인터-box-rc-refcell-arc-mutex)에서 봤다. 실무에서 만나는 것은 그렇게 노골적이지 않다. **빌림을 쥔 채로 외부 코드를 호출했는데, 그 코드가 같은 `RefCell`을 다시 빌리는** 경우다. 이벤트 버스가 전형적이다.

```rust
use std::cell::RefCell;

type Listener = Box<dyn Fn(&EventBus, &str)>;

struct EventBus {
    listeners: RefCell<Vec<Listener>>,
}

impl EventBus {
    fn subscribe(&self, f: Listener) {
        self.listeners.borrow_mut().push(f);
    }

    fn publish(&self, event: &str) {
        // listeners를 빌린 채로 리스너를 호출한다
        for f in self.listeners.borrow().iter() {
            f(self, event);
        }
    }
}

fn main() {
    let bus = EventBus { listeners: RefCell::new(Vec::new()) };
    bus.subscribe(Box::new(|_, e| println!("logger: {e}")));
    // 이벤트를 받으면 새 리스너를 등록하는 리스너
    bus.subscribe(Box::new(|bus, e| {
        if e == "user.created" {
            bus.subscribe(Box::new(|_, e| println!("welcome-mail: {e}")));
        }
    }));
    bus.publish("user.created");
}
```

```text
logger: user.created

thread 'main' (35956670) panicked at src/bin/b7_refcell_reentrant.rs:11:24:
RefCell already borrowed
note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
```

`publish`의 `for` 루프가 `borrow()` 가드를 쥔 상태에서 두 번째 리스너가 `subscribe`를 부르고, 그 안의 `borrow_mut()`(11행)가 panic했다. 컴파일러는 이것을 잡지 못한다. 런타임 검사로 옮긴 대가다.

Java로 같은 코드를 쓰면 `ArrayList`를 for-each로 도는 중에 `add`가 일어나 `ConcurrentModificationException`이 난다. 같은 버그를 두 언어 모두 런타임에 잡는 드문 경우다. 고치는 방법도 비슷하다. 순회할 스냅샷을 먼저 떠서 빌림을 끝낸 뒤 호출한다.

```rust
type Listener = Rc<dyn Fn(&EventBus, &str)>; // Box 대신 Rc (리스너 등록 코드의 Box::new도 Rc::new로)

fn publish(&self, event: &str) {
    // 빌림은 이 문장 안에서 끝난다. Rc 복제라 리스너 본체는 복사되지 않는다
    let snapshot: Vec<Listener> = self.listeners.borrow().clone();
    for f in &snapshot {
        f(self, event);
    }
}

// main의 마지막 부분 (publish를 두 번 부른다)
bus.publish("user.created");
println!("listeners = {}", bus.listeners.borrow().len());
bus.publish("user.updated");
```

실행하면 panic 없이 첫 이벤트에 logger만, 두 번째 이벤트에 logger와 welcome-mail이 출력됐고 리스너 수는 3이었다. 리스너를 Box에서 Rc로 바꿔 스냅샷 복제를 카운트 증가로 만들었다. 첫 이벤트 도중 추가된 리스너는 스냅샷에 없으므로 두 번째 이벤트부터 받는다. Java의 `CopyOnWriteArrayList`가 순회 중 추가를 다루는 방식과 같은 의미다.

일반 원칙은 **`RefCell` 가드를 쥔 채로 내가 통제하지 못하는 코드(콜백, 트레이트 객체 메서드)를 부르지 않는다**는 것이다.

---

## 8. 스레드를 넘으면: Arc, Mutex, RwLock, Atomic, LazyLock

`Rc`와 `RefCell`은 단일 스레드 전용이다. Rc가 `Send`가 아닌 이유는 [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#61-왜-rc는-send가-아닌가)에서 봤다. RefCell은 카운트가 원자적이지 않아 `Sync`가 아니며, `Arc`로 감싸도 소용없다. RefCell을 Arc로 감싸 스레드에 넘겨 보자.

```rust
let cache = Arc::new(RefCell::new(Vec::<u32>::new()));
let c = Arc::clone(&cache);
thread::spawn(move || c.borrow_mut().push(1)).join().unwrap();
```

```text
error[E0277]: `RefCell<Vec<u32>>` cannot be shared between threads safely
(중략)
    = help: the trait `Sync` is not implemented for `RefCell<Vec<u32>>`
    = note: if you want to do aliasing and mutation between multiple threads, use `std::sync::RwLock` instead
    = note: required for `Arc<RefCell<Vec<u32>>>` to implement `Send`
```

`Arc<T>`가 Send이려면 `T: Send + Sync`여야 한다. 여러 스레드가 같은 T를 공유 참조로 동시에 보게 되기 때문이다. 컴파일러가 직접 RwLock을 권한다. Rc와 Arc, RefCell과 Mutex/RwLock의 짝은 앞 글들에서 봤고, 나머지 짝은 이렇다.

| 단일 스레드 | 멀티 스레드 | Java에서 가까운 것 |
|---|---|---|
| `Cell<u64>` | `AtomicU64` | `AtomicLong` |
| `OnceCell<T>` | `OnceLock<T>` | 지연 초기화 홀더 |
| `LazyCell<T>` | `LazyLock<T>` | `static final` + 홀더 클래스 |

`Arc<Mutex<T>>` 카운터는 앞 글에서 했으니, 여기서는 읽기가 많은 기능 플래그를 `RwLock`과 `AtomicU64`로, 기본값을 `LazyLock`으로 만들고, `Arc::make_mut`로 copy-on-write를 본다.

```rust
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, RwLock};
use std::thread;

// 프로세스 전체에서 한 번만 초기화되는 전역 값 (Java의 static final + 지연 초기화 홀더)
static DEFAULT_FLAGS: LazyLock<HashMap<&'static str, bool>> = LazyLock::new(|| {
    println!("  (DEFAULT_FLAGS 초기화)");
    HashMap::from([("new-checkout", false), ("dark-mode", true)])
});

struct FeatureFlags {
    flags: RwLock<HashMap<String, bool>>,
    reads: AtomicU64,
}

impl FeatureFlags {
    fn is_on(&self, name: &str) -> bool {
        self.reads.fetch_add(1, Ordering::Relaxed);
        let flags = self.flags.read().unwrap(); // 읽기 잠금: 여러 스레드가 동시에 잡을 수 있다
        flags.get(name).copied().unwrap_or(false)
    }

    fn set(&self, name: &str, on: bool) {
        let mut flags = self.flags.write().unwrap(); // 쓰기 잠금: 혼자만 잡는다
        flags.insert(name.to_string(), on);
    }
}
```

공유 상태를 여러 스레드에서 읽고 쓰는 `main`이다.

```rust
// (앞 블록에 이어서)
fn main() {
    let initial = DEFAULT_FLAGS.iter().map(|(k, v)| (k.to_string(), *v)).collect();
    let ff = Arc::new(FeatureFlags { flags: RwLock::new(initial), reads: AtomicU64::new(0) });

    let readers: Vec<_> = (0..4)
        .map(|_| {
            let ff = Arc::clone(&ff);
            thread::spawn(move || (0..1_000).filter(|_| ff.is_on("dark-mode")).count())
        })
        .collect();
    ff.set("new-checkout", true);
    let on_counts: Vec<usize> = readers.into_iter().map(|h| h.join().unwrap()).collect();

    println!("dark-mode on counts = {on_counts:?}");
    println!("new-checkout = {}", ff.is_on("new-checkout"));
    println!("reads = {}", ff.reads.load(Ordering::Relaxed));
    println!("Arc strong count = {}", Arc::strong_count(&ff));

    // Arc::make_mut: 혼자 소유하면 제자리 수정, 공유 중이면 복제 후 수정 (copy-on-write)
    let mut config = Arc::new(vec!["a".to_string()]);
    let snapshot = Arc::clone(&config);
    Arc::make_mut(&mut config).push("b".to_string());
    let same = Arc::ptr_eq(&config, &snapshot);
    println!("config = {config:?}, snapshot = {snapshot:?}, same alloc = {same}");
    drop(snapshot);
    let before = Arc::as_ptr(&config);
    Arc::make_mut(&mut config).push("c".to_string());
    let same = std::ptr::eq(before, Arc::as_ptr(&config));
    println!("config = {config:?}, same alloc as before = {same}");
}
```

```text
  (DEFAULT_FLAGS 초기화)
dark-mode on counts = [1000, 1000, 1000, 1000]
new-checkout = true
reads = 4001
Arc strong count = 1
config = ["a", "b"], snapshot = ["a"], same alloc = false
config = ["a", "b", "c"], same alloc as before = true
```

- **`RwLock`**은 읽기 잠금(`read()`)을 여러 스레드가 동시에 잡고, 쓰기 잠금(`write()`)은 혼자 잡는다. Java의 `ReentrantReadWriteLock`과 같지만, `Mutex`처럼 **데이터를 감싸고 있어서** 잠그지 않으면 접근할 길이 없다. 읽기가 압도적이지 않으면 Mutex가 더 빠를 수 있으니 측정해 보고 고른다.
- **`AtomicU64`**는 잠금 없이 원자적으로 더한다. 통계 카운터처럼 다른 메모리와 순서를 맞출 필요가 없으면 `Ordering::Relaxed`로 충분하다. Java의 `AtomicLong`은 항상 volatile 수준의 순서를 주지만, Rust는 호출마다 고르게 한다. 확신이 없으면 `SeqCst`.
- **`LazyLock`**은 처음 접근할 때 한 번만 초기화되는 `static`이다. 초기화 출력이 한 번만 나왔다. Rust 1.80에서 안정화되어 예전에 쓰던 `lazy_static`·`once_cell` 크레이트를 대체한다.
- **`Arc::make_mut`**는 copy-on-write다. 공유 중(snapshot이 살아 있음)이면 값을 복제해 새 할당에서 수정하므로 snapshot은 그대로다. 혼자 소유할 때는 같은 할당을 제자리에서 수정했다. 읽는 쪽에는 Arc 스냅샷을 나눠 주고 바꾸는 쪽만 make_mut하는 패턴에 쓴다. Rc에도 같은 메서드가 있다.

> `Mutex`와 `RwLock`은 잠금을 쥔 스레드가 panic하면 poisoned 상태가 되어 이후 `lock()`/`read()`가 `Err`를 돌려준다([에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#7-arcmutex-공유-상태) 참고). async 코드에서 어떤 Mutex를 고를지는 [async/await와 Tokio](/2026/12/07/rust-async-tokio/#8-tokiosyncmutex와-stdsyncmutex)에서 다뤘다.

---

## 정리

- 스마트 포인터는 `Deref`와 `Drop`을 구현한 소유 타입이다. Deref가 `*p`, auto-deref 메서드 호출, deref coercion을 만들고, Drop이 스코프 끝 정리를 맡는다. Deref로 상속을 흉내 내지는 않는다.
- `Box<T>`는 힙 할당 하나다. 재귀 타입에 필요하고, `Option<Box<T>>`는 포인터 하나 크기다.
- 지역 변수는 선언 역순, 구조체 필드는 선언 순으로 drop된다. `drop(x)`는 소유권을 받아 버리는 평범한 함수이고, `let _ = x`는 즉시 버린다.
- `Rc`는 공유 소유, `Weak`는 카운트를 올리지 않는 참조다. `upgrade()`가 `Option`을 돌려주며, 마지막 강한 참조가 사라지는 순간 결정적으로 비워진다. GC 시점에 따라 비워지는 Java `WeakReference`와 다르다.
- 참조 카운트는 순환을 수거하지 못한다. 순환한 `Rc`는 `Drop`도 실행되지 않은 채 누수된다. 소유 방향을 정해 `Weak`로 끊거나, 인덱스·아레나를 쓴다.
- `Cell`은 값 통째로, `RefCell`은 런타임 빌림 검사, `OnceCell`은 한 번 초기화. RefCell 가드를 쥔 채로 콜백을 부르지 않는다.
- 스레드를 넘으면 Arc, Mutex/RwLock, Atomic, OnceLock/LazyLock이 각각의 짝이다. `Arc::make_mut`은 copy-on-write로 스냅샷 공유와 수정을 함께 다룬다.
- 고르는 순서: 힙이 필요하면 Box, 주인이 정말 여럿이어야 하면 Rc/Arc(역방향은 Weak), `&`로 받는데 바꿔야 하면 Cell/RefCell 또는 Atomic/Mutex/RwLock. Java 습관대로 모든 것을 `Rc<RefCell<T>>`나 `Arc<Mutex<T>>`로 감싸면 컴파일 시점 검사를 런타임 panic과 잠금으로 바꾸는 셈이고, 양방향 관계를 둘 다 Rc로 만들면 누수가 된다. 웹 서버의 공유 서비스 자리에는 Arc가 온다([Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)의 AppState).

다음 글 [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/)에서는 `Box<dyn Trait>`의 vtable과 객체 안전성, 그리고 newtype을 다룬다. 이 시리즈의 다른 글로 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/), [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/), [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/), [이터레이터와 클로저](/2026/12/07/rust-iterators-closures/), [async/await와 Tokio](/2026/12/07/rust-async-tokio/), [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/), [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)가 있다. 이어서 [모듈과 Cargo](/2026/12/14/rust-modules-cargo/), [테스트와 벤치마크](/2026/12/14/rust-testing-benchmarks/), [관측성과 배포](/2026/12/14/rust-observability-deployment/)에서 프로젝트 구성부터 운영까지 다룬다.

## 참고 자료

- [The Rust Programming Language, 15장 Smart Pointers](https://doc.rust-lang.org/book/ch15-00-smart-pointers.html)
- [The Rust Programming Language, 15.6 Reference Cycles Can Leak Memory](https://doc.rust-lang.org/book/ch15-06-reference-cycles.html)
- [std::cell 모듈 문서](https://doc.rust-lang.org/std/cell/index.html)
- [std::rc 모듈 문서](https://doc.rust-lang.org/std/rc/index.html)
- [std::sync::RwLock](https://doc.rust-lang.org/std/sync/struct.RwLock.html), [std::sync::LazyLock](https://doc.rust-lang.org/std/sync/struct.LazyLock.html)
- [The Rust Reference, Destructors (drop scopes)](https://doc.rust-lang.org/reference/destructors.html)
- [Java `java.lang.ref.WeakReference`](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/ref/WeakReference.html)
