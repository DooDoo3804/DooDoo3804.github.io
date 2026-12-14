---
title: "Rust 매크로와 unsafe: 코드를 만드는 코드, 컴파일러가 못 보는 곳"
subtitle: "macro_rules!, derive 절차적 매크로(syn·quote), serde, unsafe의 다섯 가지 권한, FFI, safe 추상화"
layout: post
date: "2026-12-07"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, macro, macro_rules, procedural macro, derive, syn, quote, serde, unsafe, raw pointer, ffi, extern c, split_at_mut, miri, jni, panama, sun.misc.unsafe"
description: "Java/Kotlin 개발자를 위한 Rust 매크로와 unsafe 정리. macro_rules!의 프래그먼트 지정자·반복·위생성·재귀, syn·quote로 만든 derive 매크로와 serde, Lombok·애너테이션 프로세서와의 차이, unsafe가 켜는 다섯 가지 권한과 끄지 않는 것, raw pointer, FFI, split_at_mut로 보는 safe 추상화, SAFETY 주석, sun.misc.Unsafe·JNI·FFM API와의 비교를 실행한 예제로 설명합니다."
series: "Rust 마스터"
series_order: 6
tags:
  - Rust
  - Macro
  - Unsafe
  - FFI
  - Java
categories:
  - rust
---

## 들어가며

Rust 코드에는 `println!`, `vec!`, `#[derive(Debug)]`, `#[tokio::main]`처럼 느낌표나 `#[...]`가 붙은 것이 계속 나온다. 전부 **매크로**다. 런타임에 호출되는 함수가 아니라 컴파일할 때 코드를 만들어 낸다. Java의 Lombok이나 애너테이션 프로세서와 비슷한 자리에 있지만 동작 방식은 꽤 다르다.

두 번째 주제는 표준 라이브러리와 Tokio 곳곳에 있는 `unsafe`다. 쓰면 정확히 무엇이 꺼지는지 본다.

[소유권과 빌림](/2026/12/07/rust-ownership-borrowing/), [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/)에서 다룬 빌림 규칙과 트레이트를 알고 있다고 가정한다.

**실행 환경:** `rustc 1.98.1`, edition 2024. 외부 크레이트는 `syn 3.0.10`, `quote 1.0.47`, `proc-macro2 1.0.107`, `serde 1.0.229`(feature: `derive`), `serde_json 1.0.157`을 `=`로 고정해 썼다. 모든 예제는 Cargo 워크스페이스에서 실행했고, 코드 안의 `// 출력:` 주석과 에러 출력은 실제 결과를 붙인 것이다. 긴 에러 출력은 핵심 줄만 남기고 `(중략)`으로 표시했으며, 로컬 경로는 가렸다. nightly 툴체인은 설치하지 않았으므로 Miri는 실행하지 않았다.

---

## 1. 왜 매크로인가

### 1.1 함수로는 안 되는 것

함수는 정해진 개수와 타입의 **값**을 받는다. 매크로는 **코드 조각(토큰)**을 받아 코드를 만든다. 그래서 다음 일을 할 수 있다.

- **가변 개수 인자**: `vec![1, 2, 3]`. Rust 함수에는 Java의 `String...` 같은 가변 인자가 없다.
- **컴파일 시점 검사**: `println!("{}")`에 인자를 빠뜨리면 컴파일 에러다. Java의 `String.format("%s")`은 실행해야 `MissingFormatArgumentException`이 난다.
- **아이템 생성**: 구조체, `impl` 블록, 함수를 만들어 낸다. `#[derive(Debug)]`가 `impl Debug for ...`를 만드는 식이다.

대신 매크로는 읽기 어렵고, 에러가 매크로 안쪽을 가리키기도 하며, IDE 지원도 약하다. **함수나 제네릭으로 되면 함수로 하고, 안 될 때만 매크로를 쓴다.**

### 1.2 Java/Kotlin의 코드 생성과 비교

| | 입력 | 기존 코드 수정 | 예 |
|---|---|---|---|
| Java 애너테이션 프로세서 (JSR 269) | 요소(Element) 모델, 타입 조회 가능 | 불가. **새 소스 파일만** 생성 | MapStruct, Dagger, QueryDSL Q타입 |
| Lombok | javac 내부 AST | **가능**. 표준 API 밖의 javac 내부 API를 쓴다 | `@Getter`, `@Builder` |
| Kotlin KSP / 컴파일러 플러그인 | 심볼 모델 / 컴파일러 IR | KSP는 새 파일만, 플러그인은 가능 | Room(KSP), `kotlinx.serialization`, `all-open` |
| Rust `macro_rules!` | 토큰 | 호출 위치를 펼친 코드로 대체 | `vec!`, `println!` |
| Rust 절차적 매크로 | 토큰 스트림 | derive는 덧붙이기, 속성 매크로는 대상을 통째로 대체 | serde, `#[tokio::main]` |

가장 중요한 차이는 **Rust 매크로는 타입 정보를 모른다**는 점이다. 매크로는 타입 검사보다 먼저 펼쳐지므로, derive 매크로가 받는 것은 `struct User { id: u64, ... }`라는 토큰일 뿐이다. 타입 검사는 매크로가 만든 코드를 컴파일러가 다시 검사할 때 이뤄진다.

런타임과 비교하면 더 선명하다. Jackson은 기본적으로 **런타임 리플렉션**으로 필드를 찾는다. serde는 `#[derive(Serialize)]`가 **컴파일할 때** 필드별 코드를 만들어 두므로 리플렉션이 없다. Rust에는 Java 수준의 런타임 리플렉션 자체가 없어서, JVM에서 리플렉션으로 하던 직렬화·매핑 같은 일이 Rust에서는 매크로로 옮겨 온다.

---

## 2. macro_rules!: 패턴으로 코드 만들기

`macro_rules!`는 **"이 모양의 토큰이 들어오면 이 코드로 바꿔라"**라는 규칙 목록이다. `match`처럼 위에서부터 맞춰 보고 처음 맞는 규칙으로 펼친다.

### 2.1 vec! 같은 hashmap!

{% raw %}
```rust
use std::collections::HashMap;

macro_rules! hashmap {
    ($($key:expr => $value:expr),* $(,)?) => {{
        let mut map = HashMap::new();
        $( map.insert($key, $value); )*
        map
    }};
}

fn main() {
    let ports = hashmap! {
        "http" => 80,
        "https" => 443,
    };
    let mut keys: Vec<_> = ports.keys().collect();
    keys.sort();
    println!("ports keys = {keys:?}, https = {}", ports["https"]);
    // 출력: ports keys = ["http", "https"], https = 443
}
```
{% endraw %}

- `$key:expr`: 표현식 하나를 메타변수 `$key`에 담는다. `:expr`을 **프래그먼트 지정자**라고 한다. 이 밖에 `ident`(식별자), `ty`(타입), `path`, `pat`, `block`, `item`, `literal`, `lifetime`, `vis`, `tt`(토큰 트리 하나)가 자주 쓰인다.
- 패턴 안의 `=>`는 리터럴 토큰이다. 호출하는 쪽이 `"http" => 80`처럼 써야 한다는 뜻이다.
- `$( ... ),*`: 쉼표로 구분된 **0번 이상** 반복. `+`는 1번 이상, `?`는 0번 또는 1번이다. `$(,)?`는 마지막 쉼표를 허용한다.
- 본문의 `$( map.insert($key, $value); )*`는 잡은 반복 횟수만큼 펼친다.
- 중괄호 두 겹 중 안쪽은 펼친 결과를 **블록 표현식**으로 만들어 `let ports = hashmap! {...};`처럼 값으로 쓰게 한다.

### 2.2 ident로 타입 만들기: 작은 DSL

ID를 모두 `u64`로 쓰면 `user_id`와 `order_id`를 바꿔 넣어도 컴파일된다. newtype으로 막을 수 있는데, 매번 쓰기 번거로우니 매크로로 찍어 낸다.

```rust
macro_rules! newtype {
    ($($name:ident($inner:ty);)*) => {
        $(
            #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
            pub struct $name(pub $inner);

            impl From<$inner> for $name {
                fn from(v: $inner) -> Self { $name(v) }
            }
        )*
    };
}

newtype! {
    UserId(u64);
    OrderId(u64);
}

fn main() {
    let user_id: UserId = 42.into();
    println!("{user_id:?} {:?}", OrderId(42)); // 출력: UserId(42) OrderId(42)
}
```

이제 `fn find_order(id: OrderId)`에 `UserId`를 넘기면 타입 에러다. Kotlin의 `@JvmInline value class UserId(val value: Long)`과 같은 효과다.

### 2.3 재귀와 위생성

매크로는 자기 자신을 호출할 수 있다. 아래 `max!`는 첫 인자와 나머지로 나눠 재귀한다(재귀 깊이 한도는 기본 128). `double_with_tmp!`는 위생성을 보여 준다.

{% raw %}
```rust
macro_rules! max {
    ($x:expr) => { $x };
    ($x:expr, $($rest:expr),+) => {{
        let a = $x;
        let b = max!($($rest),+);
        if a > b { a } else { b }
    }};
}

macro_rules! double_with_tmp {
    ($e:expr) => {{
        let tmp = 2;
        $e * tmp
    }};
}

fn main() {
    println!("max = {}", max!(3, 17, 5, 11)); // 출력: max = 17
    let tmp = 10;
    println!("double_with_tmp = {}", double_with_tmp!(tmp + 1)); // 출력: double_with_tmp = 22
}
```
{% endraw %}

`max!()`처럼 맞는 규칙이 없으면 `error: unexpected end of macro invocation`으로 컴파일이 실패한다.

`double_with_tmp!(tmp + 1)`은 `(10 + 1) * 2 = 22`다. 텍스트를 치환하는 C 전처리기라면 `tmp + 1 * tmp`가 되고 그 `tmp`가 매크로 안의 `2`를 가리켜 `4`가 나왔을 것이다. Rust는 두 가지로 막는다.

1. `$e:expr`은 하나의 표현식으로 들어가므로 연산자 우선순위가 섞이지 않는다.
2. 매크로 본문의 `tmp`와 호출하는 쪽의 `tmp`는 이름이 같아도 **다른 변수**다. 이것이 **위생성(hygiene)**이다.

반대 방향도 막힌다. 매크로 본문이 호출하는 쪽 지역 변수를 인자로 받지 않고 쓰려 하면 컴파일되지 않는다.

```rust
macro_rules! use_outer {
    () => {
        println!("{}", count)
    };
}

fn main() {
    let count = 3;
    use_outer!();
}
```

```text
error[E0425]: cannot find value `count` in this scope
 --> hygiene_err.rs:3:24
  |
3 |         println!("{}", count)
  |                        ^^^^^ not found in this scope
(중략)
help: an identifier with the same name exists, but is not accessible due to macro hygiene
 --> hygiene_err.rs:8:9
  |
8 |     let count = 3;
  |         ^^^^^
```

다만 `macro_rules!`의 위생성은 **지역 변수, 레이블, `$crate`**에만 적용된다. 함수, 구조체 같은 아이템 이름은 호출 위치 기준으로 해석된다. `hashmap!` 본문의 `HashMap`이 호출하는 쪽의 `use`에 의존하는 것도 이 때문이다. 다른 크레이트에 공개할 매크로라면 `::std::collections::HashMap`이나 `$crate::...`처럼 전체 경로를 쓴다.

### 2.4 펼친 결과 보기

매크로가 무엇을 만들었는지는 [`cargo-expand`](https://github.com/dtolnay/cargo-expand)로 본다. `cargo install cargo-expand`로 설치하고 크레이트에서 `cargo expand`를 실행한다. README에 따르면 이 도구는 `cargo rustc --profile=check -- -Zunpretty=expanded`를 감싼 것이고, rustfmt가 있으면 출력을 정리해 준다. `-Z` 옵션은 원래 nightly 전용이지만 현재 cargo-expand는 stable 툴체인에서도 동작한다(소스를 보면 컴파일러가 nightly가 아닐 때 스스로 `RUSTC_BOOTSTRAP`을 설정한다).

`main` 안의 `hashmap!`과 `max!(3, 17, 5, 11)`, `double_with_tmp!`는 이렇게 펼쳐진다(발췌).

```rust
    let ports =
        {
            let mut map = HashMap::new();
            map.insert("http", 80);
            map.insert("https", 443);
            map
        };
(중략)
                {
                    let a = 3;
                    let b =
                        {
                            let a = 17;
                            let b =
                                { let a = 5; let b = 11; if a > b { a } else { b } };
                            if a > b { a } else { b }
                        };
                    if a > b { a } else { b }
                }
(중략)
                {
                    let tmp /* 2928#38 */ = 2;
                    (tmp /* 2928#0 */ + 1) * tmp /* 2928#38 */
                }
```

반복은 인자 수만큼 `insert`로, 재귀는 블록 중첩으로 펼쳐졌다. 런타임에 루프나 재귀 호출이 남지 않는다. 마지막 블록은 `-Zunpretty=expanded,hygiene`으로 본 것으로, `#38`은 매크로가 만든 `tmp`, `#0`은 호출하는 쪽의 `tmp`다. 번호는 컴파일러 내부 값이라 환경마다 다를 수 있다.[^expand]

[^expand]: 이 글의 펼친 출력은 cargo-expand를 설치하지 않고, stable 툴체인에서 `RUSTC_BOOTSTRAP=1 cargo rustc -p macros-demo --bin macros-demo -- -Zunpretty=expanded`로 직접 얻었다. `RUSTC_BOOTSTRAP`은 컴파일러 빌드용 내부 변수라 직접 쓰는 것은 권하지 않는다.

---

## 3. 절차적 매크로: Rust 코드로 Rust 코드 만들기

구조체의 필드 목록을 돌면서 필드마다 코드를 만드는 일은 `macro_rules!`의 패턴만으로는 어렵다. 이럴 때 **절차적 매크로**를 쓴다. 토큰 스트림을 받아 토큰 스트림을 반환하는 **Rust 함수**이고, 컴파일러가 컴파일해 두었다가 매크로를 만날 때마다 실행한다. 세 종류가 있다.

| 종류 | 쓰는 모양 | 하는 일 | 대표 예 |
|---|---|---|---|
| derive 매크로 | `#[derive(Serialize)]` | 정의를 보고 코드를 **덧붙인다** | `serde::Serialize`, `thiserror::Error` |
| 속성 매크로 | `#[tokio::main]` | 붙은 아이템을 **대체할 코드**를 반환한다 | `#[tokio::main]`, `#[tokio::test]` |
| 함수형 매크로 | `sql!(...)` | 괄호 안 토큰을 임의의 Rust 코드로 처리한다 | `sqlx::query!` |

### 3.1 derive 매크로 만들기: Columns

구조체의 필드 이름을 컬럼 목록 상수로 만드는 `#[derive(Columns)]`를 만들어 보자. 절차적 매크로는 `proc-macro = true`로 선언한 **별도 크레이트**에 있어야 하고, 이 크레이트는 절차적 매크로 외의 공개 아이템을 내보낼 수 없다. 사용하는 쪽은 `describe-derive = { path = "../describe-derive" }`로 의존한다.

```toml
# describe-derive/Cargo.toml
[lib]
proc-macro = true

[dependencies]
proc-macro2 = "=1.0.107"
quote = "=1.0.47"
syn = "=3.0.10"
```

`syn`은 토큰 스트림을 `DeriveInput` 같은 구문 트리로 파싱하고, `quote`는 `quote! { ... }` 안에 Rust 코드를 쓰고 `#변수`로 값을 끼워 토큰을 만든다. `proc-macro2`는 둘이 기반으로 쓰는 토큰 타입 래퍼다.

```rust
// describe-derive/src/lib.rs
use proc_macro::TokenStream;
use quote::quote;
use syn::{Data, DeriveInput, Fields, parse_macro_input};

#[proc_macro_derive(Columns)]
pub fn derive_columns(input: TokenStream) -> TokenStream {
    let input = parse_macro_input!(input as DeriveInput);
    let name = &input.ident;

    let fields = match &input.data {
        Data::Struct(s) => match &s.fields {
            Fields::Named(named) => &named.named,
            _ => {
                return syn::Error::new_spanned(name, "Columns는 이름 있는 필드를 가진 struct에만 쓸 수 있습니다")
                    .to_compile_error()
                    .into();
            }
        },
        _ => {
            return syn::Error::new_spanned(name, "Columns는 struct에만 쓸 수 있습니다")
                .to_compile_error()
                .into();
        }
    };

    let columns = fields.iter().map(|f| f.ident.as_ref().unwrap().to_string());

    quote! {
        impl #name {
            pub const COLUMNS: &'static [&'static str] = &[#(#columns),*];
        }
    }
    .into()
}
```

1. `parse_macro_input!`으로 입력을 `DeriveInput`으로 파싱한다. 이름, 제네릭, 필드 목록이 들어 있다.
2. 이름 있는 필드를 가진 struct가 아니면 `syn::Error`를 **컴파일 에러 토큰**으로 반환한다. `panic!`해도 컴파일은 실패하지만, 이렇게 하면 에러가 사용자 코드의 정확한 위치를 가리킨다.
3. `quote!`로 `impl` 블록을 만든다. `#(#columns),*`는 `macro_rules!`의 `$(...),*`와 같은 반복 문법이다.

```rust
use describe_derive::Columns;
use serde::Serialize;

#[derive(Columns, Serialize)]
struct User {
    id: u64,
    email: String,
    #[serde(rename = "displayName")]
    display_name: String,
}

fn main() {
    println!("COLUMNS = {:?}", User::COLUMNS);
    let sql = format!("SELECT {} FROM users WHERE id = $1", User::COLUMNS.join(", "));
    println!("{sql}");

    let u = User { id: 1, email: "a@example.com".into(), display_name: "Alice".into() };
    println!("{}", serde_json::to_string(&u).unwrap());
}
```

```text
COLUMNS = ["id", "email", "display_name"]
SELECT id, email, display_name FROM users WHERE id = $1
{"id":1,"email":"a@example.com","displayName":"Alice"}
```

`enum Status { Active, Banned }`에 붙이면 매크로가 만든 에러가 그대로 나온다.

```text
error: Columns는 struct에만 쓸 수 있습니다
 --> macros-demo/examples/bad_derive.rs:4:6
  |
4 | enum Status {
  |      ^^^^^^
```

### 3.2 serde의 #[derive(Serialize)]가 만드는 것

같은 `User`를 펼치면 serde가 만든 코드는 다음과 같다(발췌).

```rust
const _: () =
    {
        #[allow(unused_extern_crates, clippy :: useless_attribute)]
        extern crate serde as _serde;
        ;
        #[automatically_derived]
        impl _serde::Serialize for User {
            fn serialize<__S>(&self, __serializer: __S)
                -> _serde::__private229::Result<__S::Ok, __S::Error> where
                __S: _serde::Serializer {
                let mut __serde_state =
                    _serde::Serializer::serialize_struct(__serializer, "User",
                            false as usize + 1 + 1 + 1)?;
                _serde::ser::SerializeStruct::serialize_field(&mut __serde_state,
                        "id", &self.id)?;
(중략)
                _serde::ser::SerializeStruct::serialize_field(&mut __serde_state,
                        "displayName", &self.display_name)?;
                _serde::ser::SerializeStruct::end(__serde_state)
            }
        }
    };
```

- 필드마다 `serialize_field` 호출이 **하드코딩**되어 있다. 런타임 리플렉션이 없다. 출력 포맷은 `Serializer` 구현이 정하므로 같은 코드가 JSON에도 다른 포맷에도 쓰인다.
- `#[serde(rename = "displayName")]`은 Jackson의 `@JsonProperty("displayName")`에 해당하는데, 이름이 **컴파일할 때 문자열 리터럴로 박힌다**.
- `const _` 블록은 `extern crate serde as _serde;` 같은 보조 이름을 밖으로 내보내지 않고 impl을 감싸는 관용구다.
- `Columns`는 `#[serde(rename)]`을 무시했다. **derive 매크로는 각자 원본 토큰을 따로 받고 서로의 결과를 보지 못한다.** `#[serde(...)]`는 serde의 derive가 등록한 헬퍼 속성이라 다른 매크로에는 의미 없는 토큰이다.

### 3.3 속성 매크로와 함수형 매크로

나머지 두 종류는 함수 시그니처가 다르다. 아래는 같은 크레이트에 추가해 컴파일하고 호출까지 확인한 최소 형태다.

```rust
// 속성 매크로: #[route(GET, "/users")] fn list_users() {}
#[proc_macro_attribute]
pub fn route(attr: TokenStream, item: TokenStream) -> TokenStream {
    let _ = attr; // 실제 구현이라면 attr(GET, "/users")을 파싱해 등록 코드를 덧붙인다
    item
}

// 함수형 매크로: sql!(SELECT id FROM users) → "SELECT id FROM users"
#[proc_macro]
pub fn sql(input: TokenStream) -> TokenStream {
    let text = input.to_string();
    quote!(#text).into()
}
```

- **속성 매크로**는 속성 인자와 아이템 전체를 받고, 반환한 토큰이 원래 아이템을 **대체**한다. `#[tokio::main]`은 `async fn main`을 런타임을 만들어 `block_on`하는 일반 `fn main`으로 바꿔 쓴다([async/await와 Tokio](/2026/12/07/rust-async-tokio/)에서 다룬 런타임이 여기서 만들어진다). Spring의 `@GetMapping`이 런타임에 리플렉션으로 읽히는 메타데이터인 것과 달리, 속성 매크로는 컴파일할 때 코드 자체를 바꾼다.
- **함수형 매크로**는 괄호 안의 토큰을 받는다. `sqlx::query!`는 컴파일할 때 SQL을 데이터베이스(또는 미리 저장한 쿼리 메타데이터)로 검증하고 결과 타입까지 만든다.

절차적 매크로는 컴파일 시간을 쓰고, 컴파일하는 머신에서 **임의의 코드를 실행**한다는 점도 기억해 둔다. 백엔드 개발자가 매일 만나는 것은 serde, thiserror, tokio, sqlx의 매크로이고, 직접 만드는 것은 대부분 반복을 줄이는 작은 `macro_rules!`다.

---

## 4. unsafe: 컴파일러가 검사하지 못하는 곳

### 4.1 unsafe가 켜는 다섯 가지

빌림 규칙은 안전하다고 **증명할 수 있는** 코드만 통과시키므로, 실제로는 안전한데 거절되는 코드가 있다. C 라이브러리처럼 컴파일러가 아예 볼 수 없는 영역도 있다. `unsafe`는 그런 곳에서 **"이 부분의 안전은 내가 보증한다"**고 선언하는 키워드다. [The Rust Programming Language의 Unsafe Rust 장](https://doc.rust-lang.org/book/ch20-01-unsafe-rust.html)은 unsafe 안에서만 할 수 있는 일을 다섯 가지로 정리한다.

1. raw pointer 역참조
2. unsafe 함수나 메서드 호출 (FFI로 선언한 C 함수 포함)
3. 가변 정적 변수(`static mut`) 접근·수정
4. unsafe 트레이트 구현 (`unsafe impl Send for ...` 등)
5. `union`의 필드 접근

**unsafe가 끄지 않는 것**이 더 중요하다. 빌림 검사, 타입 검사, 라이프타임 검사는 unsafe 블록 안에서도 그대로다.

```rust
fn main() {
    let mut x = 1;
    unsafe {
        let a = &mut x;
        let b = &mut x;
        *a += 1;
        *b += 1;
    }
}
```

```text
warning: unnecessary `unsafe` block
(중략)
error[E0499]: cannot borrow `x` as mutable more than once at a time
 --> still_checked.rs:5:17
  |
4 |         let a = &mut x;
  |                 ------ first mutable borrow occurs here
5 |         let b = &mut x;
  |                 ^^^^^^ second mutable borrow occurs here
6 |         *a += 1;
  |         ------- first borrow later used here
```

"필요 없는 unsafe 블록"이라는 경고와 함께 빌림 규칙 위반을 그대로 잡는다. unsafe는 검사를 끄는 스위치가 아니라, **Book이 정리한 다섯 가지 같은 연산을 추가로 허용하는** 스위치다.

### 4.2 raw pointer와 unsafe fn

raw pointer(`*const T`, `*mut T`)는 참조에서 보장을 뺀 포인터다. null일 수 있고, 가리키는 메모리가 해제되었을 수 있으며(라이프타임이 없다), 여러 `*mut T`가 같은 곳을 가리켜도 되고, 스코프를 벗어나도 아무것도 drop하지 않는다. **만드는 것은 safe, 역참조만 unsafe다.**

`unsafe fn`은 **"호출하는 쪽이 지켜야 할 계약이 있다"**는 표시이고, 계약은 문서의 `# Safety` 절에 적는 것이 관례다.

```rust
/// # Safety
/// `ptr`은 정렬된 유효한 `i32`를 가리켜야 하고, 호출하는 동안 다른 곳에서 쓰지 않아야 한다.
unsafe fn read_twice(ptr: *const i32) -> i32 {
    // SAFETY: 호출자가 위 계약을 지킨다.
    unsafe { *ptr + *ptr }
}

fn main() {
    let mut n = 10;
    let p_const = &raw const n;
    let p_mut = &raw mut n;
    // SAFETY: n은 살아 있고, 이 블록 안에서 n을 가리키는 다른 참조는 없다.
    unsafe {
        *p_mut += 1;
        println!("*p_const = {}", *p_const); // 출력: *p_const = 11
    }

    // SAFETY: &n에서 바로 만든 포인터이므로 유효하고 정렬돼 있다.
    let twice = unsafe { read_twice(&raw const n) };
    println!("read_twice = {twice}"); // 출력: read_twice = 22
}
```

- `&raw const` / `&raw mut`는 중간에 참조를 만들지 않고 바로 raw pointer를 만드는 문법이다. 정렬되지 않은 필드처럼 참조를 만드는 것 자체가 문제인 경우를 위해 있다.
- unsafe 없이 `*p`를 역참조하면 `error[E0133]: dereference of raw pointer is unsafe and requires unsafe block`으로 거절된다.
- `unsafe fn` 본문 안에서도 unsafe 연산을 다시 `unsafe { }`로 감쌌다. 예전 에디션에서는 `unsafe fn` 본문 전체가 암묵적으로 unsafe였는데, 그러면 어느 줄이 위험한지 드러나지 않는다. edition 2024에서는 감싸지 않으면 `unsafe_op_in_unsafe_fn` 경고가 나고, 컴파일러는 그 이유를 "an unsafe function restricts its caller, but its body is safe by default"라고 설명한다.

### 4.3 static mut

가변 전역 변수는 여러 스레드가 동시에 쓰면 데이터 레이스가 되므로 접근이 unsafe다. edition 2024에서는 `static mut`에 대한 **참조를 만드는 것** 자체가 기본적으로 에러(`static_mut_refs`, deny)다.

```rust
static mut NAMES: Vec<String> = Vec::new();

fn main() {
    unsafe {
        NAMES.push("a".to_string());
        println!("{}", NAMES.len());
    }
}
```

```text
error: creating a mutable reference to mutable static
 --> static_ref.rs:5:9
  |
5 |         NAMES.push("a".to_string());
  |         ^^^^^^^^^^^^^^^^^^^^^^^^^^^ mutable reference to mutable static
  |
  = note: mutable references to mutable statics are dangerous; it's undefined behavior if any other pointer to the static is used or if any other reference is created for the static while the mutable reference lives
(중략)
error: creating a shared reference to mutable static
```

`static mut COUNT: u32`를 `unsafe { COUNT += 1 }`처럼 값으로 읽고 쓰는 것은 참조를 만들지 않으므로 허용되지만, 실무에서 `static mut`를 쓸 이유는 거의 없다. 카운터는 `AtomicU64`, 한 번 초기화하는 값은 `OnceLock`/`LazyLock`, 수정 가능한 컬렉션은 `static NAMES: Mutex<Vec<String>>`처럼 safe API로 감싼 타입을 쓴다. Java의 `AtomicLong`, 지연 초기화 홀더, `Collections.synchronizedList`에 대응한다.

---

## 5. FFI: C 함수 호출하기

다른 언어의 함수를 부르는 것이 unsafe가 필요한 가장 흔한 이유다. 별도 크레이트 없이 macOS/Linux에 기본으로 링크되는 C 표준 라이브러리 함수 두 개를 불러 보자.

```rust
use std::ffi::{CStr, c_char};

// FFI: libc에 있는 C 함수 선언 (edition 2024는 `unsafe extern`을 요구한다)
unsafe extern "C" {
    // 인자가 없고 언제 불러도 UB가 없으므로 safe로 선언할 수 있다 (POSIX, pid_t = i32)
    safe fn getpid() -> i32;
    // 포인터가 NUL로 끝나는 유효한 문자열을 가리켜야 하므로 unsafe
    fn strlen(s: *const c_char) -> usize;
}

fn main() {
    println!("getpid() = {}", getpid()); // 출력: getpid() = 95125 (실행마다 다름)
    let s: &CStr = c"hello, ffi";
    // SAFETY: C 문자열 리터럴은 NUL로 끝나고 'static이다.
    let len = unsafe { strlen(s.as_ptr()) };
    println!("strlen = {len}"); // 출력: strlen = 10
}
```

- `extern "C"` 블록은 "이 시그니처의 C 함수가 링크 시점에 존재한다"는 선언이다. 시그니처가 실제 C 함수와 맞는지는 컴파일러가 확인할 수 없으므로, edition 2024부터는 블록에 `unsafe`를 붙여야 한다. 빼면 `error: extern blocks must be unsafe`다.
- 블록 안의 함수는 기본적으로 unsafe이고, 어떤 인자로 불러도 안전한 함수만 `safe fn`으로 표시할 수 있다. 그 판단도 작성자 책임이다. C의 `abs`는 안전해 보이지만 `abs(INT_MIN)`이 정의되지 않은 동작이라 `safe fn`으로 선언하면 안 된다.
- `c"..."`는 NUL로 끝나는 `&CStr` 리터럴이다. Rust의 `&str`은 NUL 종료가 아니라 C 함수에 바로 넘기면 안 된다.

실무에서는 `libc` 크레이트나 `bindgen`(C 헤더에서 선언 자동 생성)을 쓰고 그 위에 safe 래퍼를 씌운다. 반대로 Rust 함수를 C에 노출할 때는 `#[unsafe(no_mangle)] pub extern "C" fn ...`처럼 쓴다. `no_mangle`은 다른 심볼과 충돌할 수 있어 edition 2024에서 `unsafe(...)`로 감싸야 하는 속성이 되었다.

---

## 6. safe 추상화: unsafe를 안에 가두기

### 6.1 split_at_mut는 safe 코드로 만들 수 없다

슬라이스를 두 개의 가변 슬라이스로 나누는 함수를 safe 코드로만 쓰면 이렇다.

```rust
fn split_at_mut(values: &mut [i32], mid: usize) -> (&mut [i32], &mut [i32]) {
    let len = values.len();
    assert!(mid <= len);
    (&mut values[..mid], &mut values[mid..])
}
```

```text
error[E0499]: cannot borrow `*values` as mutable more than once at a time
 --> e0499.rs:4:31
  |
1 | fn split_at_mut(values: &mut [i32], mid: usize) -> (&mut [i32], &mut [i32]) {
  |                         - let's call the lifetime of this reference `'1`
...
4 |     (&mut values[..mid], &mut values[mid..])
  |     --------------------------^^^^^^--------
  |     |     |                   |
  |     |     |                   second mutable borrow occurs here
  |     |     first mutable borrow occurs here
  |     returning this value requires that `*values` is borrowed for `'1`
  |
  = help: use `.split_at_mut(position)` to obtain two mutable non-overlapping sub-slices
```

두 구간은 겹치지 않으므로 실제로는 안전하지만, borrow checker는 같은 `values`를 가변으로 두 번 빌렸다는 것만 보고 인덱스 범위는 따지지 않는다. 컴파일러가 권하는 표준 라이브러리의 `split_at_mut`는 내부에서 unsafe를 쓴다.

### 6.2 unsafe로 구현하고 safe로 노출하기

```rust
use std::slice;

fn split_at_mut(values: &mut [i32], mid: usize) -> (&mut [i32], &mut [i32]) {
    let len = values.len();
    let ptr = values.as_mut_ptr();
    assert!(mid <= len, "mid > len");

    // SAFETY: mid <= len을 위에서 확인했으므로 두 구간 [0, mid), [mid, len)은
    // 모두 `values`가 빌려 준 메모리 안에 있고(ptr.add(mid)도 같은 할당 안) 서로 겹치지 않는다.
    // 반환되는 두 슬라이스의 라이프타임은 `values`의 &mut 빌림에 묶인다.
    unsafe {
        (
            slice::from_raw_parts_mut(ptr, mid),
            slice::from_raw_parts_mut(ptr.add(mid), len - mid),
        )
    }
}

fn main() {
    let mut v = [1, 2, 3, 4, 5];
    let (left, right) = split_at_mut(&mut v, 2);
    left[0] = 100;
    right[0] = 300;
    println!("v = {v:?}"); // 출력: v = [100, 2, 300, 4, 5]
}
```

시그니처에 `unsafe`가 없다. **어떤 인자로 불러도 정의되지 않은 동작이 일어나지 않기 때문이다.** `mid`가 범위를 넘으면 `assert!`가 panic하고, 두 슬라이스는 겹치지 않으며, 둘 다 입력 `values`의 빌림에 묶인다. 이것이 Rust에서 unsafe를 다루는 기본 구조다.

- unsafe 블록은 **작게** 유지한다. 위에서 unsafe인 것은 `from_raw_parts_mut` 두 번과 `ptr.add` 한 번이다.
- 블록이 의존하는 조건(**불변식**)을 `// SAFETY:` 주석으로 적는다. 리뷰어는 그 조건이 위에서 정말 보장되는지만 확인하면 된다. Clippy의 `undocumented_unsafe_blocks` 린트를 켜면 주석 없는 unsafe 블록을 경고한다.
- 안전성은 **모듈 단위**로 성립한다. `assert!(mid <= len)`을 지우면 unsafe 블록은 그대로인데 함수 전체가 unsound해진다. 주변 safe 코드까지 함께 검토해야 한다.

`Vec`, `HashMap`, `Arc`, `Mutex`, Tokio 런타임 내부가 모두 이 구조다.

### 6.3 정의되지 않은 동작(UB)과 Miri

unsafe 코드가 계약을 어기면 **정의되지 않은 동작(UB)**이 된다. 댕글링·null·정렬되지 않은 포인터 역참조, 같은 메모리에 대한 `&mut` 두 개를 동시에 살려 두는 것(위 `split_at_mut`에서 두 번째 슬라이스를 `ptr`에서 시작하게 만드는 경우), 초기화되지 않은 메모리 읽기, 데이터 레이스 등이 대표적이다. 전체 목록은 [The Rust Reference, Behavior considered undefined](https://doc.rust-lang.org/reference/behavior-considered-undefined.html)에 있다.

UB는 **대개 그 자리에서 크래시하지 않는다.** 컴파일러는 UB가 없다는 전제로 최적화하므로, 디버그 빌드에서 멀쩡하다가 릴리스 빌드나 컴파일러 버전이 바뀌면 동작이 달라질 수 있다. 그래서 이 글은 UB 예제를 실행해 "결과"를 보여 주지 않는다. 한 번 실행한 결과가 아무 의미를 갖지 않기 때문이다.

UB를 찾는 도구는 [Miri](https://github.com/rust-lang/miri)다. 코드를 인터프리터로 실행하면서 빌림 규칙 위반, 범위 밖 접근, 초기화되지 않은 읽기를 검출한다. nightly 전용이라 `rustup +nightly component add miri` 후 `cargo +nightly miri test`로 실행한다. 이 글의 환경에는 nightly가 없어 Miri 출력은 싣지 않았다.

### 6.4 백엔드 개발자는 unsafe를 언제 쓰는가

거의 쓰지 않는다. 웹 서버, DB 접근, 메시지 처리는 safe Rust로 충분하고, unsafe는 대부분 이미 검증된 라이브러리 안쪽에 있다. 직접 마주치는 경우는 래퍼 크레이트가 없는 C 라이브러리 FFI, 병목에서의 경계 검사 제거(`get_unchecked`), 메모리 맵 파일 같은 OS 기능 정도다. 애플리케이션 크레이트에서는 루트에 `#![forbid(unsafe_code)]`를 넣어 막아 두는 것도 방법이다(의존성 크레이트에는 적용되지 않는다).

---

## 7. Java의 unsafe와 비교

| | Rust `unsafe` | `sun.misc.Unsafe` | JNI | FFM API (`java.lang.foreign`) |
|---|---|---|---|---|
| 정체 | 언어 키워드 | JDK 내부 클래스 (공식 API 아님) | 네이티브 인터페이스 | 공식 API (JDK 22에서 정식) |
| 네이티브 쪽 코드 | 필요 없음 (`extern` 선언만) | 필요 없음 | **C 글루 코드 필요** (`javac -h`로 헤더 생성) | 필요 없음 (Java에서 시그니처 기술) |
| 위험 지점 표시 | 소스의 `unsafe` 블록, 컴파일 시점 | 없음 (JDK 23+ 폐기 경고, JDK 24+ 실행 시 경고) | `native` 메서드 | restricted method 경고, `--enable-native-access`로 허용 |
| 현재 방향 | 언어의 일부 | 메모리 접근 메서드 폐기 예정 (JEP 471, JDK 23), 사용 시 경고 (JEP 498, JDK 24) | 사용 시 경고, 제한 준비 (JEP 472, JDK 24) | JNI·Unsafe의 공식 대체재 |

- **`sun.misc.Unsafe`**는 Netty 같은 라이브러리가 힙 밖 메모리나 원자적 연산에 써 온 내부 클래스다. 원자적 연산은 `VarHandle`(JDK 9, JEP 193), 힙 밖 메모리는 FFM API가 대체한다([JEP 471](https://openjdk.org/jeps/471), [JEP 498](https://openjdk.org/jeps/498)).
- **JNI**는 C 쪽에 `JNIEXPORT` 함수를 구현해 공유 라이브러리로 빌드해야 하고, C 쪽 실수는 JVM 프로세스 전체를 크래시시킨다([JEP 472](https://openjdk.org/jeps/472)).
- **FFM API**([JEP 454](https://openjdk.org/jeps/454))는 Rust의 `extern` 블록에 가장 가깝다. JEP 454 본문의 예제도 같은 `strlen`을 부른다.

```java
// JEP 454 본문의 예제 그대로 (이 글의 환경은 JDK 17이라 직접 실행하지 않았다)
Linker linker = Linker.nativeLinker();
MethodHandle strlen = linker.downcallHandle(
    linker.defaultLookup().find("strlen").get(),
    FunctionDescriptor.of(JAVA_LONG, ADDRESS)
);
try (Arena arena = Arena.ofConfined()) {
    MemorySegment str = arena.allocateFrom("Hello");
    long len          = (long)strlen.invoke(str);    // 5
}
```

FFM API도 위험한 지점을 표시한다. `Linker`의 `downcallHandle`처럼 네이티브 코드와 연결하는 메서드는 restricted method여서, `--enable-native-access` 없이 쓰면 실행 시점에 `WARNING: A restricted method in java.lang.foreign.Linker has been called` 같은 경고가 난다(JEP 454는 향후 경고 대신 예외가 될 가능성을 언급한다). 차이는 그 표시가 Rust에서는 **소스의 블록 단위로 컴파일 시점**에, Java에서는 **모듈 단위로 실행 시점**에 이뤄진다는 점이다. 그리고 Java의 일반 코드는 GC와 경계 검사가 메모리 안전을 맡지만, Rust의 일반 코드는 컴파일러가 맡고 unsafe 블록에서만 그 책임이 개발자에게 넘어온다.

---

## 정리

- 매크로는 컴파일할 때 코드를 만든다. 가변 인자, 컴파일 시점 검사, 아이템 생성처럼 함수로 안 되는 일에 쓰고, 함수로 되면 함수를 쓴다.
- `macro_rules!`는 패턴 → 코드 치환 규칙이다. 프래그먼트 지정자로 받고, `$(...),*`로 반복하며, 재귀할 수 있다. 지역 변수는 위생적이라 호출하는 쪽 변수와 섞이지 않는다. 펼친 결과는 `cargo expand`로 본다.
- 절차적 매크로는 토큰 스트림을 받아 토큰 스트림을 반환하는 Rust 함수다. 별도 `proc-macro` 크레이트에서 `syn`으로 파싱하고 `quote!`로 생성한다. 타입 정보는 모른다.
- serde의 `#[derive(Serialize)]`는 필드별 코드를 컴파일할 때 만들어 두므로 런타임 리플렉션이 없다. 애너테이션 프로세서(새 파일만 생성)나 Lombok(javac 내부 AST 수정)과 달리 언어가 공식적으로 코드 생성·대체를 지원한다.
- `unsafe`는 Book이 정리한 다섯 가지 같은 연산을 허용할 뿐, 빌림 검사와 타입 검사를 끄지 않는다.
- unsafe 블록은 작게, 불변식은 `// SAFETY:`로 적고, 바깥은 safe API로 감싼다. UB는 "실행해 보니 됐다"로 검증할 수 없으므로 라이브러리라면 Miri로 검사한다.
- 애플리케이션 백엔드 코드에서 unsafe는 드물다. FFI가 가장 흔한 이유이고, 필요 없다면 `#![forbid(unsafe_code)]`로 막아 둔다.

이 시리즈의 다른 글로 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/), [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/), [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/), [이터레이터와 클로저](/2026/12/07/rust-iterators-closures/), [async/await와 Tokio](/2026/12/07/rust-async-tokio/)가 있다. 다음 글 [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/)에서는 `Box`, `Rc`/`Weak`, `RefCell`, `Arc`를 다루고, 이어서 [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/), [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)로 시리즈를 마무리한다. 이어서 [모듈과 Cargo](/2026/12/14/rust-modules-cargo/), [테스트와 벤치마크](/2026/12/14/rust-testing-benchmarks/), [관측성과 배포](/2026/12/14/rust-observability-deployment/)에서 프로젝트 구성부터 운영까지 다룬다.

## 참고 자료

- [The Rust Programming Language, 20장 Advanced Features: Unsafe Rust](https://doc.rust-lang.org/book/ch20-01-unsafe-rust.html)
- [The Rust Programming Language, 20장 Advanced Features: Macros](https://doc.rust-lang.org/book/ch20-05-macros.html)
- [The Rust Reference, Macros By Example](https://doc.rust-lang.org/reference/macros-by-example.html)
- [The Rust Reference, Procedural Macros](https://doc.rust-lang.org/reference/procedural-macros.html)
- [The Rust Reference, Behavior considered undefined](https://doc.rust-lang.org/reference/behavior-considered-undefined.html)
- [Rust 2024 Edition Guide, Unsafe extern blocks](https://doc.rust-lang.org/edition-guide/rust-2024/unsafe-extern.html)
- [cargo-expand](https://github.com/dtolnay/cargo-expand), [syn 문서](https://docs.rs/syn), [quote 문서](https://docs.rs/quote), [serde 문서](https://serde.rs/)
- [JEP 454: Foreign Function & Memory API](https://openjdk.org/jeps/454)
- [JEP 471: Deprecate the Memory-Access Methods in sun.misc.Unsafe for Removal](https://openjdk.org/jeps/471)
- [JEP 472: Prepare to Restrict the Use of JNI](https://openjdk.org/jeps/472)
- [JEP 498: Warn upon Use of Memory-Access Methods in sun.misc.Unsafe](https://openjdk.org/jeps/498)
