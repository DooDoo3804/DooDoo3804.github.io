---
title: "Rust 모듈과 Cargo: 가시성, 워크스페이스, feature, 배포"
subtitle: "mod 트리와 pub(crate), 재노출, 패키지와 크레이트, 워크스페이스 상속, feature와 cfg, build.rs, semver와 Cargo.lock, crates.io 배포를 Gradle 멀티 모듈·Java 패키지·JPMS와 비교"
layout: post
date: "2026-12-14"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, module, visibility, pub crate, cargo, workspace, feature, cfg, build.rs, semver, cargo.lock, crates.io, publish, gradle, multi-module, java package, jpms"
description: "Java/Kotlin 개발자를 위한 Rust 모듈과 Cargo 정리. mod 선언으로 만드는 모듈 트리와 파일 배치, pub·pub(crate)·pub(super) 가시성과 E0603·E0616 에러, pub use 재노출, 패키지·크레이트·워크스페이스와 의존성 상속, feature와 cfg 조건부 컴파일, build.rs 코드 생성, semver 버전 요구와 Cargo.lock, MSRV 인식 해석기, crates.io 배포 dry-run을 Gradle 멀티 모듈, Java 패키지, JPMS와 비교하며 실행한 예제로 설명합니다."
series: "Rust 마스터"
series_order: 10
tags:
  - Rust
  - Cargo
  - Module
  - Gradle
  - Java
categories:
  - rust
---

## 들어가며

Java 백엔드 프로젝트의 뼈대는 대개 Gradle 멀티 모듈이다. `settings.gradle`에 모듈을 나열하고, 공통 버전은 version catalog로 묶고, 모듈 안에서는 패키지와 접근 제어자로 경계를 긋는다. 조금 더 엄격한 팀은 JPMS의 `module-info.java`로 공개할 패키지를 고른다.

Rust에서 그 역할은 Cargo와 모듈 시스템이 나눠 맡는다. 빌드 도구, 의존성 관리, 테스트 실행, 배포가 Cargo 하나에 들어 있고, 코드 경계는 모듈 트리와 가시성 키워드로 정한다. 용어가 비슷해 보이지만 단위가 조금씩 어긋나서, Java 감각으로 읽으면 "패키지"와 "모듈"에서 한 번씩 헷갈린다.

이 글은 작은 주문 도메인을 두 크레이트로 된 워크스페이스로 만들면서 모듈, 가시성, 워크스페이스, feature, `build.rs`, 버전 관리, 배포까지 차례로 본다. 매크로와 `cfg`의 동작 원리 일부는 [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/)에서, 실전 서버 프로젝트 구성은 [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)에서 다뤘다.

**실행 환경:**

- rustc·cargo 1.98.1, edition 2024, aarch64-apple-darwin
- 외부 크레이트는 serde 1.0.230, serde_json 1.0.157(feature를 켰을 때만)
- 모든 명령은 예제 워크스페이스에서 실제로 실행했고, 출력의 로컬 경로는 `.`으로 줄였다. crates.io 업로드는 `--dry-run`까지만 했다.

---

## 1. 용어부터 맞추기

| Rust | 뜻 | Java/Gradle에서 가까운 것 |
|---|---|---|
| 모듈(module) | 크레이트 안의 이름 공간. `mod`로 선언 | 패키지(package) |
| 크레이트(crate) | 컴파일 단위. 라이브러리 하나 또는 실행 파일 하나 | jar 하나 |
| 패키지(package) | `Cargo.toml` 하나. 크레이트를 묶는다 | Gradle 서브프로젝트 하나 |
| 워크스페이스(workspace) | 패키지 여러 개를 함께 빌드 | Gradle 멀티 모듈 빌드 |
| crates.io | 공개 레지스트리 | Maven Central |

가장 헷갈리는 것은 "모듈"이다. Java의 module은 JPMS의 배포 단위(jar 수준)를 말하지만, Rust의 module은 Java의 package에 해당하는 크레이트 내부의 이름 공간이다. 그리고 Rust의 "패키지"는 Java 패키지가 아니라 빌드 설정 하나다.

---

## 2. 모듈 트리: 디렉터리가 아니라 선언이 만든다

예제 워크스페이스의 파일 배치다.

```text
shop/
├── Cargo.toml                 # 워크스페이스 루트
├── Cargo.lock
└── crates/
    ├── shop-core/             # 라이브러리 크레이트
    │   ├── Cargo.toml
    │   ├── build.rs
    │   ├── statuses.txt
    │   └── src/
    │       ├── lib.rs         # 크레이트 루트
    │       ├── domain.rs      # mod domain
    │       ├── domain/
    │       │   └── order.rs   # mod domain::order
    │       └── pricing.rs     # mod pricing
    └── shop-api/              # 실행 파일 크레이트
        ├── Cargo.toml
        └── src/main.rs
```

Java에서는 소스 파일의 디렉터리 위치가 곧 패키지다. Rust에서는 **파일이 있는 것만으로는 아무 일도 일어나지 않는다.** 크레이트 루트(lib.rs 또는 main.rs)에서 시작해 `mod 이름;` 선언을 따라가며 컴파일러가 파일을 찾는다. `mod domain;`이 있으면 domain.rs(또는 옛 방식의 domain/mod.rs)를 읽고, 그 안의 `mod order;`가 domain/order.rs를 읽는다. 선언하지 않은 파일은 컴파일되지 않는다.

크레이트 루트는 이렇다.

```rust
//! 주문 도메인 모델

mod domain; // 비공개 모듈: 크레이트 밖에서는 경로로 접근할 수 없다
pub mod pricing;

// 재노출: 외부에서는 shop_core::Order로 쓴다
pub use domain::order::{Order, OrderId};

/// build.rs가 넣어 준 빌드 프로필 (debug / release)
pub const BUILD_PROFILE: &str = env!("SHOP_BUILD_PROFILE");

// build.rs가 OUT_DIR에 만든 코드를 그대로 붙여 넣는다
include!(concat!(env!("OUT_DIR"), "/statuses.rs"));
```

경로는 세 가지로 시작한다. 크레이트 루트에서 출발하는 `crate::`, 부모 모듈의 `super::`, 현재 모듈의 `self::`. 다른 크레이트는 이름(하이픈은 밑줄로 바뀌어 `shop_core::`)으로 시작한다. Java의 import와 달리 `use`는 지역 별칭을 만드는 것이고, 경로가 보이는지(가시성)는 따로 검사된다.

---

## 3. 가시성: 기본은 비공개

Rust의 모든 아이템(함수, 구조체, 필드, 모듈)은 **기본이 비공개**다. 비공개 아이템은 선언된 모듈과 그 자식 모듈에서만 보인다. 넓히는 방법은 `pub` 계열 키워드다.

```rust
pub mod order;

/// 크레이트 안에서만 쓰는 감사 로그
pub(crate) fn audit(event: &str) -> String {
    format!("[audit] {event}")
}
```

위는 `domain.rs`다. 이 함수를 쓰는 `domain/order.rs`는 이렇게 생겼다.

```rust
use super::audit; // 부모 모듈(domain)의 pub(crate) 함수
use crate::pricing;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(feature = "json", derive(serde::Serialize))]
pub struct OrderId(pub u64);

#[derive(Debug)]
#[cfg_attr(feature = "json", derive(serde::Serialize))]
pub struct Order {
    pub id: OrderId,
    items: Vec<u32>,           // 비공개 필드
    pub(crate) discount_pct: u32, // 크레이트 안에서만 보이는 필드
}
```

메서드는 같은 파일 아래쪽에 있다.

```rust
impl Order {
    pub fn new(id: u64, items: Vec<u32>) -> Self {
        Order { id: OrderId(id), items, discount_pct: 10 }
    }

    pub fn total(&self) -> u32 {
        pricing::apply_discount(self.subtotal(), self.discount_pct)
    }

    fn subtotal(&self) -> u32 {
        self.items.iter().sum()
    }

    pub fn place(&self) -> String {
        audit(&format!("order {} placed, total {}", self.id.0, self.total()))
    }

    #[cfg(feature = "json")]
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("Order는 항상 직렬화된다")
    }
}
```

`pricing.rs`에는 공개 함수와 비공개 도우미가 하나씩 있다.

```rust
/// 할인율(%)을 적용한 금액. 원 단위 미만은 버린다.
pub fn apply_discount(amount: u32, pct: u32) -> u32 {
    amount - percent_of(amount, pct)
}

// pub이 없으면 이 모듈 안에서만 보인다 (Java의 private에 가깝다)
fn percent_of(amount: u32, pct: u32) -> u32 {
    amount * pct / 100
}
```

키워드와 Java의 대응은 이렇다.

| Rust | 보이는 범위 | Java에서 가까운 것 |
|---|---|---|
| (없음) | 현재 모듈과 그 자식 | `private`보다 넓고 package-private보다 좁다 |
| `pub(super)` | 부모 모듈까지 | 없음 |
| `pub(in crate::domain)` | 지정한 조상 모듈까지 | 없음 |
| `pub(crate)` | 크레이트 전체 | package-private을 jar 전체로 넓힌 것, 또는 JPMS에서 exports하지 않은 public |
| `pub` | 어디서나 (경로가 열려 있다면) | `public` + JPMS `exports` |

Java와 다른 점이 두 가지 있다. 첫째, Rust의 비공개는 **타입이 아니라 모듈 단위**다. 같은 모듈에 있는 다른 타입이나 함수도 비공개 필드에 접근할 수 있다. 자식 모듈도 부모의 비공개 아이템을 본다. 그래서 `order.rs`의 테스트 모듈이 비공개 함수를 그대로 테스트할 수 있다(다음 글에서 다룬다). 둘째, `protected`가 없다. 상속이 없으니 필요도 없다.

### 3.1 크레이트 밖에서 보면

`shop-api` 크레이트에서 경계를 넘어 보면 컴파일러가 막는다.

```rust
use shop_core::domain::order::Order as Inner;
use shop_core::Order;

fn main() {
    let order = Order::new(1, vec![1_000]);
    println!("{:?}", order.items);
    println!("{}", order.discount_pct);
    println!("{}", shop_core::pricing::percent_of(1_000, 10));
    let _ = Inner::new(2, vec![]);
}
```

```text
error[E0603]: module `domain` is private
 --> crates/shop-api/src/bin/bad.rs:1:16
  |
1 | use shop_core::domain::order::Order as Inner;
  |                ^^^^^^         ----- struct `Order` is not publicly re-exported
  |                |
  |                private module
(중략)
error[E0603]: function `percent_of` is private
 --> crates/shop-api/src/bin/bad.rs:8:40
(중략)
error[E0616]: field `items` of struct `Order` is private
 --> crates/shop-api/src/bin/bad.rs:6:28
(중략)
error[E0616]: field `discount_pct` of struct `Order` is private
 --> crates/shop-api/src/bin/bad.rs:7:26
```

`Order` 자체는 `pub`이지만 `domain` 모듈이 비공개라 그 경로로는 닿지 않는다. 경로가 열려 있어야 공개 아이템에 접근할 수 있다. `pub(crate)` 필드인 `discount_pct`는 크레이트 밖에서는 비공개 필드와 똑같이 취급된다.

---

## 4. pub use: 내부 구조와 공개 API를 분리한다

`lib.rs`의 `pub use domain::order::{Order, OrderId};`가 **재노출(re-export)**이다. 내부 모듈 `domain`은 숨기고, 그 안의 타입만 크레이트 최상위로 꺼냈다. 사용하는 쪽은 `shop_core::Order`만 알면 되고, 나중에 내부 파일 구조를 바꿔도 공개 경로는 그대로다.

Java에는 이에 해당하는 기능이 없다. 클래스의 FQCN이 곧 디렉터리 위치라, 패키지를 옮기면 import하는 모든 코드가 바뀐다. JPMS의 `exports`는 "어느 패키지를 공개할지"는 고르지만 "다른 이름으로 보여 주기"는 못 한다. `requires transitive`가 의존 모듈을 함께 노출하는 데 가까운데, Rust에서는 `pub use other_crate;`로 같은 일을 한다.

표준 라이브러리도 이 방식을 쓴다. `std::collections::HashMap`은 실제로는 더 깊은 내부 모듈에 정의되어 있고, 사용자는 재노출된 경로만 쓴다. 라이브러리를 만든다면 크레이트 루트에 공개 API를 모아 두는 것이 관례다.

---

## 5. 패키지와 크레이트, 그리고 실행 파일

`shop-api`의 `Cargo.toml`이다.

```toml
[package]
name = "shop-api"
version.workspace = true
edition.workspace = true
license.workspace = true
publish = false

[features]
json = ["shop-core/json"]

[dependencies]
shop-core = { workspace = true }
```

패키지 하나에는 라이브러리 크레이트가 최대 하나(src/lib.rs), 실행 파일 크레이트가 여러 개(src/main.rs와 src/bin 아래 파일들) 들어갈 수 있다. 3.1절의 에러 예제는 src/bin/bad.rs로 잠깐 추가했던 두 번째 실행 파일이었다. Gradle에서 `mainClass`로 진입점을 지정하던 것과 달리, 파일 위치가 곧 진입점이다.

`main.rs`는 `shop-core`의 공개 API만 쓴다.

```rust
use shop_core::{BUILD_PROFILE, Order, STATUSES, pricing};

fn main() {
    let order = Order::new(42, vec![12_000, 8_000]);
    println!("profile = {BUILD_PROFILE}, statuses = {STATUSES:?}");
    println!("total = {}", order.total());
    println!("discount 15% of 10000 = {}", pricing::apply_discount(10_000, 15));
    println!("{}", order.place());

    #[cfg(feature = "json")]
    println!("json = {}", order.to_json());
}
```

```text
$ cargo run -q -p shop-api
profile = debug, statuses = ["CREATED", "PAID", "SHIPPED", "CANCELLED"]
total = 18000
discount 15% of 10000 = 8500
[audit] order 42 placed, total 18000
```

`place()`는 공개 메서드라 크레이트 밖에서 부를 수 있고, 그 안에서 크레이트 내부용 `audit`을 쓴다. 공개 API 뒤에 내부 구현을 숨기는 평범한 구조다.

---

## 6. 워크스페이스: Gradle 멀티 모듈에 해당

루트 `Cargo.toml`이다.

```toml
[workspace]
resolver = "3"
members = ["crates/shop-core", "crates/shop-api"]

[workspace.package]
version = "0.3.0"
edition = "2024"
license = "MIT"
rust-version = "1.85"

[workspace.dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"
shop-core = { path = "crates/shop-core", version = "0.3.0" }
```

- `members`는 Gradle `settings.gradle`의 `include`다. 이렇게 `[package]` 없이 워크스페이스만 정의한 루트(virtual workspace)는 에디션에서 resolver를 정할 수 없으므로 직접 적어야 한다. 이 줄을 지우고 빌드하면 `virtual workspace defaulting to resolver = "1"` 경고와 함께 옛 해석기로 동작했다.
- `[workspace.package]`는 버전, 에디션, 라이선스 같은 공통 메타데이터다. 멤버는 `version.workspace = true`처럼 물려받는다. Gradle의 `allprojects { version = ... }`나 convention plugin에 해당한다.
- `[workspace.dependencies]`는 의존성 버전을 한곳에 모은다. 멤버에서는 `serde = { workspace = true }`로 가져다 쓴다. Gradle version catalog(`libs.versions.toml`)와 같은 역할이다.
- 내부 크레이트도 같은 표에 `path`와 `version`을 함께 적었다. 로컬 개발에서는 `path`를, crates.io 배포본에서는 `version`을 쓴다.

워크스페이스 멤버는 **`Cargo.lock`과 `target/` 디렉터리를 공유**한다. 의존성 버전이 워크스페이스 전체에서 하나로 맞춰지고, 같은 의존성을 멤버마다 다시 컴파일하지 않는다.

```text
$ cargo build --workspace
   Compiling shop-core v0.3.0 (./crates/shop-core)
   Compiling shop-api v0.3.0 (./crates/shop-api)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.58s
```

의존 순서대로 `shop-core`가 먼저 빌드됐다. 특정 멤버만 다루려면 `-p 이름`을 쓴다. `cargo test --workspace`는 모든 멤버의 테스트를, `cargo run -p shop-api`는 그 실행 파일만 돌린다. Gradle의 `:shop-api:run`에 해당한다.

| Gradle 멀티 모듈 | Cargo 워크스페이스 |
|---|---|
| `settings.gradle`의 `include` | `[workspace] members` |
| version catalog | `[workspace.dependencies]` |
| `allprojects`, convention plugin | `[workspace.package]` + `*.workspace = true` |
| `implementation(project(":core"))` | `shop-core = { workspace = true }` 또는 `path` |
| `api` vs `implementation` | 구분 없음. 공개 API에 남의 타입을 노출하면 사용하는 쪽도 그 크레이트를 알게 된다 |
| 모듈별 `build/` | 공유 `target/` |
| Gradle lockfile(선택) | `Cargo.lock`(항상) |

Gradle의 `api`/`implementation` 구분이 Rust에는 없다는 점은 기억해 둘 만하다. 의존성은 컴파일에는 항상 쓰이고, 사용하는 쪽에 보이는지는 4절의 `pub use`로 정한다.

---

## 7. feature: 선택적 기능과 조건부 컴파일

`shop-core`의 `Cargo.toml`이다.

```toml
[package]
name = "shop-core"
description = "주문 도메인 모델 예제"
version.workspace = true
edition.workspace = true
license.workspace = true
rust-version.workspace = true

[features]
default = []
json = ["dep:serde", "dep:serde_json"]

[dependencies]
serde = { workspace = true, optional = true }
serde_json = { workspace = true, optional = true }
```

`json` feature를 켜면 선택적 의존성 두 개가 활성화된다. 코드에서는 `#[cfg(feature = "json")]`로 아이템 자체를 넣거나 빼고, `#[cfg_attr(feature = "json", derive(...))]`로 속성을 조건부로 붙였다(3절의 `order.rs`). feature가 꺼져 있으면 `to_json` 메서드는 **컴파일 결과에 존재하지 않는다.**

```text
$ cargo run -q -p shop-api --features json
profile = debug, statuses = ["CREATED", "PAID", "SHIPPED", "CANCELLED"]
total = 18000
discount 15% of 10000 = 8500
[audit] order 42 placed, total 18000
json = {"id":42,"items":[12000,8000],"discount_pct":10}
```

비공개 필드도 직렬화됐다. derive 매크로가 같은 모듈 안에 코드를 만들기 때문이다. 의존성 트리도 feature에 따라 달라진다.

```text
$ cargo tree -p shop-api
shop-api v0.3.0 (./crates/shop-api)
└── shop-core v0.3.0 (./crates/shop-core)

$ cargo tree -p shop-api --features json
shop-api v0.3.0 (./crates/shop-api)
└── shop-core v0.3.0 (./crates/shop-core)
    ├── serde v1.0.230
    │   ├── serde_core v1.0.230
    │   └── serde_derive v1.0.230 (proc-macro)
(중략)
    └── serde_json v1.0.157
(중략)
```

feature를 끄면 serde 계열이 아예 빌드되지 않는다. 누가 어떤 feature를 켰는지는 `-e features -i`로 역추적할 수 있다.

```text
$ cargo tree -e features -i shop-core --features json
shop-core v0.3.0 (./crates/shop-core)
├── shop-core feature "default" (command-line)
│   └── shop-api v0.3.0 (./crates/shop-api)
│       ├── shop-api feature "default" (command-line)
│       └── shop-api feature "json" (command-line)
└── shop-core feature "json" (command-line)
    └── shop-api feature "json" (command-line)
```

`(command-line)`은 명령줄에서 켰다는 표시다. 워크스페이스 루트에서 `-p` 없이 `--features json`을 주면 그 이름의 feature를 가진 멤버 모두(여기서는 둘 다)에 적용된다. 그 밖에 shop-core의 json은 shop-api의 json feature를 통해서도 켜진다는 경로가 보인다.

알아 둘 규칙이 하나 있다. **feature는 더하기만 해야 한다.** 한 빌드 안에서 같은 크레이트는 한 번만 컴파일되고, 여러 의존자가 켠 feature의 합집합으로 빌드된다(feature unification). A 크레이트가 `json`을 켜면 B 크레이트도 `json`이 켜진 `shop-core`를 받는다. 그래서 "feature를 켜면 기능이 빠진다"거나 서로 배타적인 feature는 설계하지 않는다.

Java 쪽에서 비슷한 것을 찾으면 Maven의 `optional` 의존성, Gradle의 feature variant, Spring Boot의 `@ConditionalOnClass`다. 다만 Spring의 조건은 **런타임에 클래스패스를 보고** 빈 등록을 결정하고, Rust의 feature는 **컴파일할 때** 코드를 넣거나 뺀다. 꺼진 기능의 코드와 의존성은 바이너리에 없다.

---

## 8. build.rs: 컴파일 전에 실행되는 Rust 코드

패키지 루트에 `build.rs`가 있으면 Cargo는 크레이트를 컴파일하기 전에 그것을 먼저 빌드해 실행한다. 예제는 두 가지 일을 한다.

```rust
use std::{env, fs, path::Path};

fn main() {
    // statuses.txt가 바뀔 때만 build.rs를 다시 실행한다
    println!("cargo::rerun-if-changed=statuses.txt");

    // 1) 빌드 정보를 환경 변수로 넘긴다 -> 코드에서 env!("SHOP_BUILD_PROFILE")
    let profile = env::var("PROFILE").unwrap();
    println!("cargo::rustc-env=SHOP_BUILD_PROFILE={profile}");

    // 2) 데이터 파일로 Rust 코드를 생성한다 -> 코드에서 include!
    let src = fs::read_to_string("statuses.txt").unwrap();
    let items: Vec<String> = src
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| format!("{l:?}"))
        .collect();
    let code = format!("pub const STATUSES: &[&str] = &[{}];\n", items.join(", "));
    let out = Path::new(&env::var("OUT_DIR").unwrap()).join("statuses.rs");
    fs::write(out, code).unwrap();
}
```

- `cargo::` 접두사로 출력한 줄은 Cargo에 보내는 지시다. `rustc-env`는 컴파일할 때 환경 변수를 넣고, 코드에서는 `env!` 매크로로 **컴파일 시점에** 읽는다. 5절 출력의 `profile = debug`가 여기서 왔고, release 빌드에서는 `profile = release`가 찍혔다.
- 생성한 파일은 반드시 `OUT_DIR` 아래에 쓴다. 소스 디렉터리를 건드리지 않는 것이 규칙이다. 만들어진 파일은 이렇다.

```text
pub const STATUSES: &[&str] = &["CREATED", "PAID", "SHIPPED", "CANCELLED"];
```

- `rerun-if-changed`가 없으면 Cargo는 패키지의 아무 파일이나 바뀔 때마다 `build.rs`를 다시 실행한다. `statuses.txt`에 `REFUNDED`를 추가하고 다시 실행하자 출력이 `statuses = ["CREATED", "PAID", "SHIPPED", "CANCELLED", "REFUNDED"]`로 바뀌었다.

실무에서 `build.rs`는 protobuf·gRPC 코드 생성(tonic-build), C 라이브러리 빌드와 링크(cc 크레이트), git 커밋 해시 삽입에 쓴다. Gradle이라면 `generateProto` 같은 태스크나 `git-commit-id` 플러그인, Maven의 리소스 필터링이 하던 일이다. 차이는 빌드 로직도 같은 언어로 쓰고, 생성된 코드는 일반 소스처럼 타입 검사를 받는다는 점이다. 대신 `build.rs`는 빌드하는 머신에서 임의의 코드를 실행하므로, 의존성의 `build.rs`도 공급망 검토 대상이다.

---

## 9. 버전과 semver, 그리고 Cargo.lock

Cargo의 의존성 버전 표기는 **기본이 semver 호환 범위**다. `serde = "1"`은 "정확히 1"이 아니다.

| 표기 | 의미 | 예 |
|---|---|---|
| `"1.2.3"`(= `^1.2.3`) | 1.2.3 이상, 2.0.0 미만 | 1.9.0 허용 |
| `"0.3.1"` | 0.3.1 이상, 0.4.0 미만 | 0.x에서는 minor가 호환 경계 |
| `"~1.2.3"` | 1.2.3 이상, 1.3.0 미만 | patch만 허용 |
| `"=1.2.3"` | 정확히 1.2.3 | 고정 |
| `">=1.2, <1.5"` | 직접 쓴 범위 | 드물다 |

Maven에서 `<version>1.2.3</version>`은 사실상 고정 버전이고, 범위 표기는 드물게 쓴다. Cargo는 반대다. 범위가 기본이고, 실제로 쓰일 정확한 버전은 **`Cargo.lock`**에 기록된다. 그래서 같은 lock 파일이면 언제 빌드해도 같은 버전이 나온다. `cargo update`가 lock 파일 안의 버전을 범위 안에서 올리고, `cargo update -p serde`처럼 하나만 올릴 수도 있다. 예전에는 "실행 파일은 커밋, 라이브러리는 무시"가 관례였지만, Cargo 팀은 2023년에 이 지침을 바꿔 라이브러리도 프로젝트 사정에 맞게 커밋해도 된다고 했고, `cargo new`도 더 이상 `Cargo.lock`을 무시 목록에 넣지 않는다.

예제 워크스페이스에서 lock 파일을 새로 만들면 이런 줄이 나온다.

```text
$ cargo generate-lockfile
    Updating crates.io index
     Locking 11 packages to latest Rust 1.85 compatible versions
```

`[workspace.package]`에 `rust-version = "1.85"`를 적었기 때문이다. resolver 3(edition 2024의 기본)은 MSRV를 고려해, 선언한 Rust 버전에서 컴파일되는 범위 안의 최신 버전을 고른다. Java로 치면 "JDK 17 타깃이니 JDK 21이 필요한 라이브러리 버전은 고르지 않는" 해석기다.

Gradle과 크게 다른 점이 하나 더 있다. Gradle은 같은 라이브러리의 버전이 충돌하면 하나(기본은 가장 높은 버전)만 고른다. Cargo는 **semver 호환 범위 안에서는 하나로 합치고, 호환되지 않는 메이저 버전은 함께 넣는다.** 예를 들어 어떤 의존성이 `rand 0.8`을, 다른 의존성이 `rand 0.9`를 쓰면 둘 다 빌드된다. 클래스패스 충돌(`NoSuchMethodError`)은 없는 대신 바이너리가 커지고, 두 버전의 타입은 서로 다른 타입으로 취급된다. 중복은 `cargo tree -d`로 찾는다.

라이브러리를 배포한다면 공개 API를 깨는 변경에서 버전을 올려야 한다. 1.x라면 메이저, 0.x라면 minor다. 무엇이 깨지는 변경인지는 Cargo Book의 SemVer Compatibility 장에 정리되어 있고, `cargo-semver-checks` 도구가 이전 버전과 공개 API를 비교해 준다(이 글에서는 실행하지 않았다).

---

## 10. crates.io 배포

배포 전에 무엇이 패키지에 들어가는지 확인한다.

```text
$ cargo package -p shop-core --list
warning: manifest has no documentation, homepage or repository
(중략)
Cargo.lock
Cargo.toml
Cargo.toml.orig
build.rs
src/domain/order.rs
src/domain.rs
src/lib.rs
src/pricing.rs
statuses.txt
```

Cargo.toml.orig가 원래 파일이고, Cargo.toml은 `workspace = true` 상속을 실제 값으로 풀어 쓴 정규화된 버전이다. build.rs가 읽는 statuses.txt도 들어 있다. 빠졌다면 배포본에서 빌드가 실패한다. `--dry-run`은 업로드 직전까지 모두 해 본다.

```text
$ cargo publish -p shop-core --dry-run
(중략)
   Packaging shop-core v0.3.0 (./crates/shop-core)
    Packaged 9 files, 6.8KiB (3.2KiB compressed)
   Verifying shop-core v0.3.0 (./crates/shop-core)
   Compiling shop-core v0.3.0 (./target/package/shop-core-0.3.0)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 1.29s
   Uploading shop-core v0.3.0 (./crates/shop-core)
warning: aborting upload due to dry run
```

`Verifying` 단계가 중요하다. 압축한 패키지를 따로 풀어서 **패키지 안의 파일만으로** 다시 빌드한다. 로컬에서만 있던 파일에 의존하는 실수를 여기서 잡는다. `publish = false`를 둔 `shop-api`는 dry-run에서도 거절된다.

```text
error: `shop-api` cannot be published.
`package.publish` must be set to `true` or a non-empty list in Cargo.toml to publish.
```

실제 배포는 crates.io 계정으로 발급한 토큰으로 `cargo login` 후 `cargo publish`다. Maven Central처럼 그룹 ID 소유 검증이나 GPG 서명 절차는 없고, 크레이트 이름은 먼저 등록한 사람의 것이다. 대신 한 번 올린 버전은 지울 수 없다. 문제가 있으면 `cargo yank --version 0.3.0`으로 새 프로젝트가 그 버전을 고르지 못하게만 할 수 있고, 이미 lock 파일에 적힌 프로젝트는 계속 받을 수 있다. 문서는 docs.rs가 자동으로 빌드해 호스팅한다. 사내 라이브러리라면 `[registries]` 설정으로 사설 레지스트리(Artifactory, Cloudsmith 등)를 쓴다.

---

## 11. 자주 쓰는 명령: Gradle과 나란히

| 하고 싶은 일 | Gradle | Cargo |
|---|---|---|
| 빌드 | `./gradlew build` | `cargo build` (최적화는 `--release`) |
| 빌드 없이 타입 검사만 | 없음 (`compileJava`가 가장 가깝다) | `cargo check` |
| 실행 | `./gradlew :api:run` | `cargo run -p shop-api` |
| 테스트 | `./gradlew test` | `cargo test --workspace` |
| 의존성 트리 | `./gradlew dependencies` | `cargo tree` |
| 의존성 추가 | 빌드 파일 직접 수정 | `cargo add serde --features derive` |
| 의존성 갱신 | 버전 직접 수정 | `cargo update` (lock 파일만 갱신) |
| 포맷, 린트 | Spotless, Checkstyle 플러그인 | `cargo fmt`, `cargo clippy` (기본 제공) |
| API 문서 | `./gradlew javadoc` | `cargo doc --open` |
| 배포 | `publish` 태스크 + 서명 설정 | `cargo publish` |

`cargo check`는 코드 생성을 건너뛰고 타입·빌림 검사만 해서 `cargo build`보다 훨씬 빠르다. 편집 중에는 이것을 돌리고, IDE의 rust-analyzer도 같은 검사를 쓴다.

문서 주석은 두 종류다. 아이템 위의 `///`는 그 아이템의 문서이고, 파일 맨 위의 `//!`는 그것을 담은 모듈(또는 크레이트)의 문서다. `lib.rs`의 첫 줄 `//! 주문 도메인 모델`이 크레이트 첫 페이지 설명이 된다. 본문은 Markdown이다(Java도 JDK 23의 JEP 467부터 `///` Markdown 문서 주석을 지원한다). 차이는 그 안의 코드 블록이 테스트로 실행된다는 점이다. 이것이 다음 글의 doc test다.

Gradle 빌드 스크립트는 Groovy·Kotlin 코드라서 무엇이든 할 수 있는 대신 빌드마다 모양이 다르다. `Cargo.toml`은 선언형 설정뿐이고, 코드가 필요한 일은 `build.rs`로 격리된다. 그래서 처음 보는 Rust 프로젝트도 대개 같은 명령으로 빌드되고 테스트된다. 대신 Gradle처럼 커스텀 태스크를 정의하는 기능은 없어서, 배포 스크립트 같은 것은 `cargo xtask` 관례(워크스페이스 안에 작업용 실행 파일 크레이트를 두는 것)나 Makefile, just 같은 도구로 처리한다.

---

## 정리

- Rust의 모듈은 Java의 패키지, 크레이트는 jar, 패키지는 Gradle 서브프로젝트, 워크스페이스는 멀티 모듈 빌드에 해당한다.
- 모듈 트리는 디렉터리가 아니라 `mod` 선언이 만든다. 선언하지 않은 파일은 컴파일되지 않는다.
- 가시성은 기본이 비공개이고 모듈 단위다. `pub(crate)`, `pub(super)`, `pub(in path)`로 범위를 고른다. 공개 아이템도 경로가 열려 있어야 닿는다(E0603).
- `pub use` 재노출로 내부 구조와 공개 API 경로를 분리한다. Java에는 대응 기능이 없다.
- 워크스페이스는 `Cargo.lock`과 `target/`을 공유하고, `[workspace.package]`와 `[workspace.dependencies]`로 메타데이터와 버전을 한곳에 모은다.
- feature는 컴파일 시점에 코드와 의존성을 넣거나 빼며, 합집합으로 합쳐지므로 더하기만 해야 한다.
- `build.rs`는 컴파일 전에 실행되어 환경 변수를 넘기거나 `OUT_DIR`에 코드를 생성한다.
- 버전 표기는 기본이 semver 범위이고 정확한 버전은 `Cargo.lock`이 고정한다. 호환되지 않는 메이저 버전은 함께 들어간다.
- 배포 전에는 `cargo package --list`와 `cargo publish --dry-run`으로 패키지 내용과 독립 빌드를 확인한다.

다음 글 [테스트와 벤치마크](/2026/12/14/rust-testing-benchmarks/)에서는 모듈 가시성 덕분에 가능한 단위 테스트 배치부터 시작한다. 이 시리즈의 다른 글로 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/), [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/), [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/), [이터레이터와 클로저](/2026/12/07/rust-iterators-closures/), [async/await와 Tokio](/2026/12/07/rust-async-tokio/), [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/), [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/), [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/), [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/), [관측성과 배포](/2026/12/14/rust-observability-deployment/)가 있다.

## 참고 자료

- [The Rust Programming Language, 7장 Managing Growing Projects with Packages, Crates, and Modules](https://doc.rust-lang.org/book/ch07-00-managing-growing-projects-with-packages-crates-and-modules.html)
- [The Rust Reference, Visibility and Privacy](https://doc.rust-lang.org/reference/visibility-and-privacy.html)
- [The Cargo Book: Workspaces](https://doc.rust-lang.org/cargo/reference/workspaces.html), [Features](https://doc.rust-lang.org/cargo/reference/features.html), [Build Scripts](https://doc.rust-lang.org/cargo/reference/build-scripts.html)
- [The Cargo Book: Specifying Dependencies](https://doc.rust-lang.org/cargo/reference/specifying-dependencies.html), [SemVer Compatibility](https://doc.rust-lang.org/cargo/reference/semver.html)
- [The Cargo Book: Publishing on crates.io](https://doc.rust-lang.org/cargo/reference/publishing.html)
- [Rust Blog: Change in Guidance on Committing Lockfiles](https://blog.rust-lang.org/2023/08/29/committing-lockfiles.html)
- [Gradle: Multi-Project Builds](https://docs.gradle.org/current/userguide/multi_project_builds.html), [Version Catalogs](https://docs.gradle.org/current/userguide/version_catalogs.html)
