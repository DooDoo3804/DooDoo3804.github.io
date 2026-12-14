---
title: "Rust 테스트와 벤치마크: cargo test부터 proptest, criterion까지"
subtitle: "단위·통합·문서 테스트, should_panic, 트레이트 주입과 mockall, proptest 축소, criterion 벤치마크, cargo-nextest, cargo-llvm-cov를 JUnit 5·Mockito·jqwik·JMH와 비교"
layout: post
date: "2026-12-14"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, test, cargo test, unit test, integration test, doctest, should_panic, mockall, mock, proptest, property based testing, criterion, benchmark, cargo-nextest, cargo-llvm-cov, coverage, junit, mockito, jqwik, jmh, jacoco"
description: "Java/Kotlin 개발자를 위한 Rust 테스트 정리. 같은 파일의 #[cfg(test)] 단위 테스트와 비공개 함수 테스트, should_panic·Result 반환·ignore, tests 디렉터리의 통합 테스트와 공용 모듈, 문서 테스트, 트레이트 주입 가짜 구현과 mockall, proptest의 속성 기반 테스트와 축소, criterion 벤치마크와 변화 감지, cargo-nextest, cargo-llvm-cov 커버리지를 JUnit 5, Mockito, jqwik, JMH, JaCoCo와 비교하며 실행한 예제로 설명합니다."
series: "Rust 마스터"
series_order: 11
tags:
  - Rust
  - Testing
  - Benchmark
  - JUnit
  - Java
categories:
  - rust
---

## 들어가며

Java 프로젝트에서 테스트를 돌리려면 먼저 고를 것이 많다. JUnit 5, AssertJ, Mockito, 필요하면 jqwik과 JMH, 커버리지는 JaCoCo, 실행은 Gradle의 test 태스크다. 전부 따로 설정하는 라이브러리이고 플러그인이다.

Rust는 테스트 러너와 단언 매크로가 언어와 Cargo에 들어 있다. `#[test]`를 붙이고 `cargo test`를 치면 끝이다. 목 객체, 속성 기반 테스트, 벤치마크는 크레이트를 더하지만, 실행은 여전히 Cargo 명령 하나다.

이 글은 계좌와 이체를 다루는 작은 라이브러리 하나로 단위 테스트, 통합 테스트, 문서 테스트, 목킹, 속성 기반 테스트, 벤치마크, 커버리지까지 차례로 돌려 본다. 모듈 가시성과 `#[cfg]`는 [모듈과 Cargo](/2026/12/14/rust-modules-cargo/)에서, 웹 핸들러를 소켓 없이 테스트하는 방법은 [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/#10-테스트-소켓-없이-router를-직접-호출하기)에서 다뤘다.

**실행 환경:**

- rustc·cargo 1.98.1, edition 2024, aarch64-apple-darwin
- 개발 의존성: mockall 0.15.0, proptest 1.12.0, criterion 0.8.2
- 도구: cargo-nextest 0.9.152, cargo-llvm-cov 0.9.4(`cargo install --locked`로 설치)
- 모든 명령은 실제로 실행했고, 출력의 로컬 경로는 `.`으로 줄였다. 실패 출력은 코드를 일부러 틀리게 바꿔 실행한 뒤 되돌린 것이다. thread id, 시간, 벤치마크 수치는 실행마다 다르다.

---

## 1. 테스트는 세 군데에 산다

| 종류 | 위치 | 보는 범위 | JUnit/Gradle에서 가까운 것 |
|---|---|---|---|
| 단위 테스트 | 같은 파일의 `#[cfg(test)] mod tests` | 비공개 아이템까지 | `src/test/java`의 같은 패키지 테스트 |
| 통합 테스트 | `tests/*.rs`, 파일마다 별도 크레이트 | 공개 API만 | Failsafe 통합 테스트, 별도 소스 세트 |
| 문서 테스트 | 문서 주석 안의 코드 블록 | 공개 API만 | 없음 |

가장 낯선 것은 단위 테스트가 **같은 파일**에 있다는 점이다. Java는 `src/main`과 `src/test`를 나누고 같은 패키지에 두어 package-private까지 접근한다. Rust는 [모듈과 Cargo](/2026/12/14/rust-modules-cargo/#3-가시성-기본은-비공개)에서 본 대로 자식 모듈이 부모의 비공개 아이템을 볼 수 있어서, 파일 안에 자식 모듈 `tests`를 두면 비공개 함수와 필드를 그대로 테스트할 수 있다. `#[cfg(test)]`가 붙은 모듈은 `cargo test`로 빌드할 때만 컴파일되므로 배포 바이너리에는 들어가지 않는다.

---

## 2. 단위 테스트

예제의 계좌 타입이다. `src/account.rs`의 앞부분이다.

~~~rust
#[derive(Debug, PartialEq)]
pub enum BankError {
    Insufficient { balance: u64, requested: u64 },
}

#[derive(Debug)]
pub struct Account {
    pub id: u64,
    balance: u64,
}

impl Account {
    /// 새 계좌를 연다. id 0은 허용하지 않는다.
    ///
    /// # Panics
    ///
    /// `id`가 0이면 panic한다.
    pub fn open(id: u64, balance: u64) -> Self {
        assert!(id != 0, "account id must be non-zero");
        Account { id, balance }
    }

    pub fn balance(&self) -> u64 {
        self.balance
    }

    /// 수수료를 포함해 출금한다.
    ///
    /// ```
    /// use bank::account::Account;
    ///
    /// let mut acc = Account::open(1, 10_000);
    /// acc.withdraw(5_000).unwrap();
    /// assert_eq!(acc.balance(), 4_500); // 수수료 10%
    /// ```
    pub fn withdraw(&mut self, amount: u64) -> Result<(), BankError> {
        let total = amount + fee_for(amount);
        if total > self.balance {
            return Err(BankError::Insufficient { balance: self.balance, requested: total });
        }
        self.balance -= total;
        Ok(())
    }
}

// 비공개 함수: 같은 파일의 테스트 모듈에서는 바로 부를 수 있다
fn fee_for(amount: u64) -> u64 {
    amount / 10
}
~~~

같은 파일 아래쪽의 테스트 모듈이다.

```rust
#[cfg(test)]
mod tests {
    use super::*; // 부모 모듈의 비공개 아이템까지 가져온다

    #[test]
    fn fee_is_ten_percent() {
        assert_eq!(fee_for(5_000), 500); // 비공개 함수 직접 테스트
    }

    #[test]
    fn withdraw_reduces_balance() {
        let mut acc = Account::open(1, 10_000);
        acc.withdraw(1_000).unwrap();
        assert_eq!(acc.balance, 8_900); // 비공개 필드도 보인다
    }

    #[test]
    fn insufficient_balance_is_error() {
        let mut acc = Account::open(1, 1_000);
        let err = acc.withdraw(1_000).unwrap_err();
        assert_eq!(err, BankError::Insufficient { balance: 1_000, requested: 1_100 });
    }

    #[test]
    #[should_panic(expected = "must be non-zero")]
    fn zero_id_panics() {
        Account::open(0, 0);
    }

    #[test]
    fn returns_result() -> Result<(), BankError> {
        let mut acc = Account::open(7, 2_200);
        acc.withdraw(2_000)?; // Err이면 테스트 실패
        Ok(())
    }

    #[test]
    #[ignore = "외부 원장 서버가 필요하다"]
    fn talks_to_real_ledger() {}
}
```

- **단언은 매크로다.** `assert!`, `assert_eq!`, `assert_ne!`가 기본이고, 실패하면 panic한다. 테스트 러너는 panic을 실패로 센다. 비교하려는 타입은 `PartialEq`와 `Debug`를 구현해야 한다(실패 메시지에 값을 찍기 위해서다).
- **`#[should_panic(expected = "...")]`**은 JUnit 5의 `assertThrows`에 해당한다. `expected`는 panic 메시지에 포함되어야 할 문자열이다. 빼면 어떤 panic이든 통과하므로, 엉뚱한 곳에서 난 panic을 놓치지 않도록 적어 두는 편이 좋다.
- **`Result`를 반환하는 테스트**는 본문에서 `?`를 쓸 수 있다. `Err`를 반환하면 실패다. 이 경우 `#[should_panic]`은 함께 쓸 수 없고, 에러를 기대한다면 위 세 번째 테스트처럼 `unwrap_err()`로 꺼내 비교한다.
- **`#[ignore]`**는 JUnit의 `@Disabled`다. 이유 문자열을 붙일 수 있고, 실행 결과에도 찍힌다.

```text
$ cargo test
(중략)
     Running unittests src/lib.rs (target/debug/deps/bank-93a9350c3bee463e)

running 11 tests
test account::tests::talks_to_real_ledger ... ignored, 외부 원장 서버가 필요하다
test account::tests::returns_result ... ok
test account::tests::withdraw_reduces_balance ... ok
test account::tests::fee_is_ten_percent ... ok
test account::tests::insufficient_balance_is_error ... ok
test transfer::tests::insufficient_does_not_record ... ok
test transfer::tests::transfer_records_with_fake ... ok
test transfer::tests::storage_error_is_mapped ... ok
test account::tests::zero_id_panics - should panic ... ok
test codec::tests::split_preserves_total ... ok
test codec::tests::format_then_parse_roundtrips ... ok

test result: ok. 10 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.01s
```

출력 순서가 뒤섞여 있다. **테스트는 기본적으로 여러 스레드에서 병렬로 실행된다.** JUnit 5는 병렬 실행을 설정으로 켜야 하지만, Rust는 반대로 기본이 병렬이다. 그래서 테스트끼리 전역 상태나 같은 파일을 공유하면 안 된다. 순서가 필요하면 `cargo test -- --test-threads=1`로 끈다.

실패하면 이렇게 보인다. 첫 테스트의 기대값을 400으로 바꿔 실행했다.

```text
---- account::tests::fee_is_ten_percent stdout ----

thread 'account::tests::fee_is_ten_percent' (589702) panicked at src/account.rs:57:9:
assertion `left == right` failed
  left: 500
 right: 400
```

AssertJ처럼 풍부한 메시지는 아니다. 실무에서는 `pretty_assertions`(차이를 색으로 표시) 같은 크레이트를 더하기도 한다.

### 2.1 JUnit 5와 대응

| JUnit 5 | Rust |
|---|---|
| `@Test` | `#[test]` |
| `assertEquals`, `assertTrue` | `assert_eq!`, `assert!` |
| `assertThrows` | `#[should_panic(expected = ...)]`, 또는 `Result`를 꺼내 비교 |
| `@Disabled("이유")` | `#[ignore = "이유"]` |
| `@BeforeEach`, `@AfterEach` | 없음. 도우미 함수와 `Drop`으로 정리 |
| `@Nested` | 테스트 모듈 안의 중첩 모듈 |
| `@ParameterizedTest` | 없음. 반복문이나 `rstest` 같은 크레이트 |
| `@Tag`, 테스트 필터 | 이름 필터(`cargo test codec`) |

생명주기 어노테이션이 없다는 점이 가장 크다. 준비 코드는 평범한 함수로 빼고, 정리는 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/#4-drop과-raii-해제-시점이-코드에-보인다)에서 본 `Drop`에 맡긴다. 임시 디렉터리 같은 자원은 값이 스코프를 벗어날 때 지워지므로, 테스트가 실패해 panic으로 끝나도 정리된다.

---

## 3. 실행과 필터링

`cargo test` 뒤의 첫 인자는 이름 필터다. 이름에 그 문자열이 들어간 테스트만 돈다. `--` 뒤는 테스트 러너에 넘기는 옵션이다.

```text
$ cargo test -q --lib codec
running 2 tests
..
test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 9 filtered out; finished in 0.00s

$ cargo test -q --lib -- --ignored
running 1 test
.
test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 10 filtered out; finished in 0.00s
```

| 하고 싶은 일 | 명령 |
|---|---|
| 이름으로 고르기 | `cargo test codec` |
| 무시한 테스트만 | `cargo test -- --ignored` (전부는 `--include-ignored`) |
| 통과한 테스트의 출력도 보기 | `cargo test -- --nocapture` |
| 직렬 실행 | `cargo test -- --test-threads=1` |
| 단위 테스트만 / 특정 통합 테스트 파일만 | `cargo test --lib` / `cargo test --test account_api` |
| 문서 테스트만 | `cargo test --doc` |

`println!` 출력은 통과한 테스트에서는 숨겨지고 실패한 테스트에서만 보인다. Gradle에서 `testLogging.showStandardStreams`를 켜던 일이 `--nocapture`다.

---

## 4. 통합 테스트: tests 디렉터리

`tests/` 아래의 각 파일은 **별도의 크레이트**로 컴파일되어, 라이브러리를 외부 사용자처럼 쓴다. 공개 API만 보이므로 2절의 비공개 필드 접근 같은 것은 할 수 없다.

여러 파일이 같은 도우미를 쓰려면 `tests/common/mod.rs`에 둔다. `tests/common.rs`로 두면 그것도 테스트 크레이트로 취급되어 "0 tests"가 한 줄 더 찍히기 때문에 이 배치가 관례다.

```rust
use bank::account::Account;

/// 여러 통합 테스트 파일이 함께 쓰는 도우미
pub fn rich_account(id: u64) -> Account {
    Account::open(id, 1_000_000)
}
```

`tests/account_api.rs`에서는 `mod common;`으로 가져온다.

```rust
mod common;

use bank::account::BankError;
use bank::codec::format_amount;

#[test]
fn withdraw_through_public_api() {
    let mut acc = common::rich_account(1);
    acc.withdraw(100_000).unwrap();
    assert_eq!(format_amount(acc.balance()), "890,000");
}

#[test]
fn overdraft_is_rejected() {
    let mut acc = common::rich_account(2);
    let err = acc.withdraw(1_000_000).unwrap_err();
    assert!(matches!(err, BankError::Insufficient { .. }));
}
```

```text
     Running tests/account_api.rs (target/debug/deps/account_api-17578893b2d54fb8)

running 2 tests
test overdraft_is_rejected ... ok
test withdraw_through_public_api ... ok

test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
```

통합 테스트 파일마다 실행 파일이 하나씩 생기므로, 파일이 많아지면 링크 시간이 늘어난다. 큰 프로젝트는 `tests/it/main.rs` 하나에 모듈로 모으기도 한다. 실행 파일 크레이트(`main.rs`만 있는 패키지)는 통합 테스트에서 가져다 쓸 수 없으므로, 로직은 `lib.rs`에 두고 `main.rs`를 얇게 유지한다. [Axum 글](/2026/12/10/rust-axum-rest-api/#2-프로젝트-구성)에서 `lib.rs`와 `main.rs`를 나눈 이유가 이것이다.

---

## 5. 문서 테스트: 예제가 곧 테스트

2절의 `withdraw` 문서 주석 안 코드 블록과, 아래 `format_amount`의 예제는 `cargo test`가 각각 별도 프로그램으로 컴파일해 실행한다.

~~~rust
/// 금액을 세 자리마다 쉼표를 넣은 문자열로 바꾼다.
///
/// ```
/// assert_eq!(bank::codec::format_amount(1_234_567), "1,234,567");
/// ```
pub fn format_amount(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}
~~~

```text
$ cargo test --doc
test src/codec.rs - codec::format_amount (line 3) ... ok
test src/account.rs - account::Account::withdraw (line 29) ... ok
test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s
```

문서의 예제가 API 변경으로 낡으면 테스트가 실패한다. Javadoc의 `{@code ...}` 예제는 아무도 컴파일하지 않으므로 쉽게 틀린 채로 남는데, Rust에서는 그럴 수 없다. 문서 테스트는 외부 크레이트처럼 컴파일되므로 `bank::` 경로로 공개 API를 써야 한다.

코드 블록에 속성을 붙여 동작을 바꿀 수 있다. `no_run`은 컴파일만 하고(네트워크 호출 예제 등), `ignore`는 건너뛰고, `should_panic`은 panic을 기대하며, `compile_fail`은 **컴파일이 실패해야** 통과한다. 마지막 것은 "이렇게 쓰면 타입 에러가 난다"는 API 설계를 문서로 보증할 때 쓴다.

---

## 6. 목킹: 트레이트로 주입하고, 필요하면 mockall

Mockito는 런타임에 바이트코드를 만들어 어떤 클래스든 가짜로 바꾼다. Rust에는 런타임 리플렉션이 없으므로([매크로와 unsafe](/2026/12/07/rust-macros-unsafe/#1-왜-매크로인가)), 바꿔 끼울 지점은 **설계 단계에서 트레이트로** 만든다. Spring에서 서비스가 인터페이스에 의존하게 만드는 것과 같은 구조다.

```rust
/// 잔액 조회와 기록을 맡는 저장소. 운영에서는 DB, 테스트에서는 가짜 구현을 넣는다.
#[cfg_attr(test, mockall::automock)]
pub trait Ledger {
    fn balance(&self, account: u64) -> Option<u64>;
    fn record(&mut self, from: u64, to: u64, amount: u64) -> Result<(), String>;
}

#[derive(Debug, PartialEq)]
pub enum TransferError {
    UnknownAccount(u64),
    Insufficient,
    Storage(String),
}

/// 서비스 로직: 저장소 구현은 모르고 트레이트만 안다
pub fn transfer<L: Ledger>(ledger: &mut L, from: u64, to: u64, amount: u64) -> Result<(), TransferError> {
    let balance = ledger.balance(from).ok_or(TransferError::UnknownAccount(from))?;
    ledger.balance(to).ok_or(TransferError::UnknownAccount(to))?;
    if balance < amount {
        return Err(TransferError::Insufficient);
    }
    ledger.record(from, to, amount).map_err(TransferError::Storage)
}
```

제네릭(`L: Ledger`)으로 받았으므로 운영 코드와 테스트 코드가 각각의 구현으로 단형화된다. 테스트용 가짜 때문에 운영 코드에 동적 디스패치 비용이 생기지 않는다([제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/#9-spring의-인터페이스-주입은-어떻게-옮기나)).

### 6.1 손으로 만든 가짜 구현

같은 파일의 테스트 모듈 앞부분이다.

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use mockall::predicate::eq;
    use std::collections::HashMap;

    // 1) 손으로 만든 가짜 구현: 상태를 가진 인메모리 저장소
    #[derive(Default)]
    struct FakeLedger {
        balances: HashMap<u64, u64>,
        records: Vec<(u64, u64, u64)>,
    }

    impl Ledger for FakeLedger {
        fn balance(&self, account: u64) -> Option<u64> {
            self.balances.get(&account).copied()
        }
        fn record(&mut self, from: u64, to: u64, amount: u64) -> Result<(), String> {
            self.records.push((from, to, amount));
            Ok(())
        }
    }

    #[test]
    fn transfer_records_with_fake() {
        let mut ledger = FakeLedger { balances: HashMap::from([(1, 500), (2, 0)]), ..Default::default() };
        transfer(&mut ledger, 1, 2, 300).unwrap();
        assert_eq!(ledger.records, vec![(1, 2, 300)]);
    }
```

가짜 구현은 상태를 가진 작은 인메모리 저장소다. 호출 횟수를 검증하는 대신 **결과 상태**(`records`)를 검사한다. 상태 기반 검증이라 구현 세부가 바뀌어도 잘 깨지지 않는다. 트레이트 메서드가 몇 개 안 되면 이 방식으로 충분하다.

### 6.2 mockall

호출 인자나 횟수 자체를 검증하고 싶으면 mockall을 쓴다. 트레이트에 붙인 `#[cfg_attr(test, mockall::automock)]`이 테스트 빌드에서만 `MockLedger` 타입을 만들어 준다.

```rust
    // 2) mockall이 만든 MockLedger: 호출 기대값을 검증한다
    #[test]
    fn insufficient_does_not_record() {
        let mut mock = MockLedger::new();
        mock.expect_balance().with(eq(1)).return_const(Some(100));
        mock.expect_balance().with(eq(2)).return_const(Some(0));
        mock.expect_record().times(0); // 한 번도 불리면 안 된다

        assert_eq!(transfer(&mut mock, 1, 2, 300), Err(TransferError::Insufficient));
    }

    #[test]
    fn storage_error_is_mapped() {
        let mut mock = MockLedger::new();
        mock.expect_balance().return_const(Some(1_000));
        mock.expect_record()
            .with(eq(1), eq(2), eq(300))
            .times(1)
            .returning(|_, _, _| Err("disk full".to_string()));

        let err = transfer(&mut mock, 1, 2, 300).unwrap_err();
        assert_eq!(err, TransferError::Storage("disk full".into()));
    }
}
```

Mockito로 옮기면 `when(ledger.balance(1)).thenReturn(Optional.of(100L))`이 `expect_balance().with(eq(1)).return_const(...)`이고, `verify(ledger, never()).record(...)`가 `times(0)`이다. 기대한 횟수만큼 불리지 않으면 mock이 drop될 때 검증된다. 첫 테스트의 `times(0)`을 `times(1)`로 바꿔 실행하면 이렇다.

```text
thread 'transfer::tests::insufficient_does_not_record' (592294) panicked at src/transfer.rs:2:18:
MockLedger::record: Expectation(<anything>) called 0 time(s) which is fewer than expected 1
```

Mockito와 다른 점이 몇 가지 있다.

- **목은 컴파일 시점에 생성된다.** 트레이트에 없는 메서드를 기대하면 컴파일 에러다. 대신 트레이트가 아닌 구체 타입이나 자유 함수, 정적 메서드를 갈아 끼우는 것은 어렵다(mockall의 `mock!` 매크로로 일부 가능하지만 코드 구조를 바꾸는 편이 낫다).
- **`cfg_attr(test, ...)`로 만든 목은 그 크레이트의 단위 테스트에서만 보인다.** 통합 테스트는 라이브러리를 일반 빌드로 가져오므로 `MockLedger`가 없다. 통합 테스트에서 쓰려면 목 생성을 feature로 켜거나, 6.1처럼 가짜 구현을 직접 쓴다.
- **기대하지 않은 호출은 바로 panic이다.** Mockito의 기본값(아무 설정 없이 부르면 `null`이나 0 반환)과 달리, 기대값을 정하지 않은 메서드를 부르면 "No matching expectation found"로 실패한다.

---

## 7. 속성 기반 테스트: proptest

예시 몇 개를 고르는 대신, 입력 전체에 대해 성립해야 하는 **속성**을 적고 무작위 입력으로 검사한다. jqwik의 `@Property`와 `@ForAll`에 해당한다. `codec.rs`의 나머지 함수들이다.

```rust
/// 쉼표가 들어간 금액 문자열을 읽는다. 형식이 틀리면 None.
pub fn parse_amount(s: &str) -> Option<u64> {
    let groups: Vec<&str> = s.split(',').collect();
    let (first, rest) = groups.split_first()?;
    let first_ok = (1..=3).contains(&first.len());
    if !first_ok || rest.iter().any(|g| g.len() != 3) {
        return None;
    }
    groups.concat().parse().ok()
}

/// 총액을 n명에게 나눈다. 나머지는 앞사람부터 1씩 더 받는다.
pub fn split_evenly(total: u64, n: u64) -> Vec<u64> {
    let (q, r) = (total / n, total % n);
    (0..n).map(|i| if i < r { q + 1 } else { q }).collect()
}
```

속성은 두 가지다. 포맷했다가 다시 읽으면 원래 값이어야 하고(왕복), 나눈 몫의 합은 총액과 같아야 한다.

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        // 어떤 금액이든 문자열로 바꿨다가 다시 읽으면 원래 값이어야 한다
        #[test]
        fn format_then_parse_roundtrips(n in any::<u64>()) {
            prop_assert_eq!(parse_amount(&format_amount(n)), Some(n));
        }

        // 나눈 몫의 합은 총액과 같고, 최대·최소 차이는 1 이하여야 한다
        #[test]
        fn split_preserves_total(total in 0u64..1_000_000, n in 1u64..50) {
            let parts = split_evenly(total, n);
            prop_assert_eq!(parts.iter().sum::<u64>(), total);
            let (max, min) = (parts.iter().max().unwrap(), parts.iter().min().unwrap());
            prop_assert!(max - min <= 1);
        }
    }
}
```

`n in any::<u64>()`, `total in 0u64..1_000_000`이 입력 생성 전략이다. 기본 설정에서 각 속성은 256개의 무작위 입력으로 실행된다. 2절 출력의 두 proptest 테스트가 그 결과다.

proptest의 진가는 실패했을 때 나온다. `split_evenly`를 나머지를 버리는 `vec![total / n; n as usize]`로 바꿔 실행했다.

```text
---- codec::tests::split_preserves_total stdout ----
proptest: Saving this and future failures in ./proptest-regressions/codec.txt
(중략)
thread 'codec::tests::split_preserves_total' (592729) panicked at src/codec.rs:39:5:
Test failed: assertion failed: `(left == right)` 
  left: `169686`,
 right: `169687` at src/codec.rs:50.
minimal failing input: total = 169687, n = 2
	successes: 1
	local rejects: 0
	global rejects: 0
```

- **축소(shrinking).** 실패한 무작위 입력을 더 작은 입력으로 줄여 가며 여전히 실패하는 지점을 찾는다. `n`은 실패할 수 있는 가장 작은 값인 2까지 줄었다. `total`은 홀수이기만 하면 실패하므로 이번 실행에서는 더 줄지 않았다. 축소가 항상 수학적 최솟값을 찾는 것은 아니다.
- **회귀 파일.** 실패한 입력의 시드를 `proptest-regressions/codec.txt`에 저장하고, 다음 실행부터는 그 입력을 먼저 돌린다. 파일 첫머리에도 저장소에 커밋하라는 권고가 적혀 있다. jqwik이 이전 실패 시드를 데이터베이스에 저장하는 것과 같다.

속성 기반 테스트는 직렬화·역직렬화 왕복, 파서, 금액 계산처럼 "모든 입력에서 지켜야 할 규칙"이 분명한 코드에 특히 잘 맞는다.

---

## 8. 벤치마크: criterion

표준 라이브러리의 `#[bench]`는 아직 nightly 전용이라, stable에서는 criterion을 쓴다. JMH에 해당한다. `Cargo.toml`에 벤치마크 대상을 등록하고 기본 하네스를 끈다.

```toml
[package]
name = "bank"
version = "0.1.0"
edition = "2024"

[dev-dependencies]
mockall = "=0.15.0"
proptest = "=1.12.0"
criterion = "=0.8.2"

[[bench]]
name = "codec"
harness = false
```

`benches/codec.rs`에서 5절의 `format_amount`를 단순한 구현과 비교한다.

```rust
use bank::codec::format_amount;
use criterion::{Criterion, criterion_group, criterion_main};
use std::hint::black_box;

// 비교 대상: 문자열을 뒤집어 3자리마다 쉼표를 넣는 단순한 구현
fn format_amount_naive(n: u64) -> String {
    let rev: Vec<char> = n.to_string().chars().rev().collect();
    let chunks: Vec<String> = rev.chunks(3).map(|c| c.iter().rev().collect()).collect();
    chunks.into_iter().rev().collect::<Vec<_>>().join(",")
}

fn bench_format(c: &mut Criterion) {
    let mut group = c.benchmark_group("format_amount");
    group.bench_function("push", |b| b.iter(|| format_amount(black_box(1_234_567_890))));
    group.bench_function("naive", |b| b.iter(|| format_amount_naive(black_box(1_234_567_890))));
    group.finish();
}

criterion_group!(benches, bench_format);
criterion_main!(benches);
```

`black_box`는 JMH의 `Blackhole`과 같은 역할이다. 입력이 상수라는 것을 컴파일러가 알면 계산을 통째로 컴파일 시점에 끝내 버릴 수 있으므로, "이 값은 모른다"고 가려 둔다.

```text
$ cargo bench --bench codec -- --warm-up-time 1 --measurement-time 3
(중략)
format_amount/push      time:   [40.088 ns 40.259 ns 40.452 ns]
Found 4 outliers among 100 measurements (4.00%)
  4 (4.00%) low mild
(중략)
format_amount/naive     time:   [214.66 ns 215.46 ns 216.34 ns]
Found 7 outliers among 100 measurements (7.00%)
  7 (7.00%) high mild
```

세 숫자는 평균 실행 시간의 95% 신뢰 구간(하한, 추정치, 상한)이다. 이 기계, 이 실행에서는 `push` 구현이 약 5배 빨랐다. 중간 `Vec`과 `String`을 여러 번 만드는 비용 차이로 보인다. criterion은 결과를 `target/criterion/`에 저장하고, 다음 실행 때 이전 결과와 비교한다.

```text
format_amount/push      time:   [40.792 ns 40.945 ns 41.110 ns]
                        change: [+0.5476% +1.0028% +1.4395%] (p = 0.00 < 0.05)
                        Change within noise threshold.
```

코드를 바꾸지 않고 다시 돌렸더니 1% 차이가 통계적으로는 유의하지만 잡음 범위(기본 ±2%) 안이라고 판정했다. 최적화 전후를 비교할 때 이 출력이 근거가 된다.

JMH와 비교하면 JIT 워밍업과 포크 설정을 신경 쓸 필요가 없다. Rust 바이너리는 실행 전에 이미 최적화되어 있기 때문이다. 다만 CPU 캐시와 분기 예측기 상태 때문에 워밍업은 여전히 하고, 노트북처럼 클럭이 오르내리는 환경에서는 수치가 흔들린다. 벤치마크는 release 프로필로 빌드된다.

---

## 9. cargo-nextest: 테스트마다 프로세스 하나

cargo-nextest는 `cargo test`를 대체하는 러너다. 테스트를 **각각 별도 프로세스**로 실행한다.

```text
$ cargo nextest run
    Starting 12 tests across 2 binaries (1 test skipped)
        PASS [   0.007s] ( 1/12) bank transfer::tests::insufficient_does_not_record
        PASS [   0.007s] ( 2/12) bank transfer::tests::storage_error_is_mapped
(중략)
        PASS [   0.005s] (11/12) bank::account_api withdraw_through_public_api
        PASS [   0.013s] (12/12) bank codec::tests::format_then_parse_roundtrips
────────────
     Summary [   0.013s] 12 tests run: 12 passed, 1 skipped
```

- 테스트 바이너리 여러 개(단위, 통합)의 테스트를 한꺼번에 스케줄해 병렬로 돌린다. `cargo test`는 바이너리를 하나씩 차례로 실행한다.
- 프로세스가 분리되어 있어 한 테스트의 전역 상태나 panic이 다른 테스트에 번지지 않는다. 느린 테스트 감지, 실패 시 재시도, JUnit XML 출력(CI 연동)도 설정 파일로 켠다.
- 대신 **문서 테스트는 실행하지 않는다.** CI에서는 `cargo nextest run`과 `cargo test --doc`를 함께 돌리는 구성이 흔하다.

Gradle의 test 태스크가 JVM 프로세스를 포크해 테스트 클래스를 나눠 주는 것(`maxParallelForks`)과 비교하면, nextest는 그 단위를 테스트 함수 하나까지 내린 것이다. Rust 프로세스는 시작 비용이 작아서 가능한 방식이다.

---

## 10. 커버리지: cargo-llvm-cov

rustc는 LLVM의 소스 기반 커버리지 계측을 지원하고, cargo-llvm-cov가 그것을 Cargo 명령으로 감싼다. JaCoCo 에이전트처럼 바이트코드를 계측하는 것이 아니라 컴파일할 때 카운터를 넣는다.

```text
$ cargo llvm-cov --summary-only
(중략)
Filename                      Regions    Missed Regions     Cover   Functions  Missed Functions  Executed       Lines      Missed Lines     Cover  (생략)
-----------------------------------------------------------------------------------------------------------------------------------------
account.rs                         55                 3    94.55%          10                 1    90.00%          40                 1    97.50%
codec.rs                           61                 2    96.72%           5                 0   100.00%          25                 1    96.00%
transfer.rs                        85                 2    97.65%           7                 0   100.00%          38                 0   100.00%
-----------------------------------------------------------------------------------------------------------------------------------------
TOTAL                             201                 7    96.52%          22                 1    95.45%         103                 2    98.06%
```

오른쪽의 분기(Branches) 열은 생략했다(이 실행에서는 모두 0이었다). 함수 하나가 실행되지 않은 것은 `#[ignore]`한 `talks_to_real_ledger`다. Region은 LLVM이 실행 여부를 세는 코드 조각 단위로, 한 줄 안의 `&&` 양쪽처럼 줄보다 잘게 나뉜다. `cargo llvm-cov --html`은 JaCoCo 리포트처럼 줄마다 색칠한 HTML을 만들고, `--lcov`는 Codecov 같은 서비스에 올릴 형식을 낸다. `cargo llvm-cov nextest`로 nextest와 함께 쓸 수도 있다.

---

## 11. JVM 도구와 나란히 보기

| 용도 | Java/Kotlin | Rust |
|---|---|---|
| 테스트 프레임워크 | JUnit 5 + Gradle/Maven 플러그인 | 내장 (`#[test]`, `cargo test`) |
| 단언 | AssertJ, Hamcrest | `assert!` 계열, `pretty_assertions` |
| 목 | Mockito (런타임 프록시) | 트레이트 주입 + 가짜 구현, mockall (컴파일 시점 생성) |
| 속성 기반 | jqwik | proptest, quickcheck |
| 마이크로 벤치마크 | JMH | criterion, divan |
| 병렬 실행 | 설정으로 켬, 포크 단위 | 기본 병렬 (스레드), nextest는 프로세스 단위 |
| 커버리지 | JaCoCo (바이트코드 계측) | cargo-llvm-cov (컴파일 시점 계측) |
| 문서 예제 검증 | 없음 | 문서 테스트 |
| 통합 테스트 컨테이너 | Testcontainers | testcontainers-rs 크레이트 |

정리하면 Rust 테스트 도구는 "설정이 적은 대신, 테스트하기 쉬운 구조를 코드 설계로 만들어야 하는" 쪽이다. 리플렉션으로 아무 클래스나 가짜로 바꾸는 Mockito식 방법이 없으므로, 외부 시스템과의 경계를 트레이트로 긋는 습관이 테스트 가능성을 결정한다.

---

## 정리

- 단위 테스트는 같은 파일의 `#[cfg(test)] mod tests`에 두고, 자식 모듈이므로 비공개 함수와 필드까지 테스트한다. 테스트 빌드에서만 컴파일된다.
- `assert_eq!` 등 단언 매크로가 panic하면 실패다. `#[should_panic(expected = ...)]`, `Result` 반환 테스트, `#[ignore]`가 JUnit의 `assertThrows`, 예외 전파, `@Disabled`에 해당한다.
- 테스트는 기본적으로 병렬 실행된다. `cargo test 이름`으로 거르고, `--` 뒤에 러너 옵션을 준다.
- `tests/` 아래 파일은 각자 별도 크레이트로, 공개 API만 쓰는 통합 테스트다. 공용 도우미는 `tests/common/mod.rs`에 둔다.
- 문서 주석의 코드 블록은 문서 테스트로 실행되어, 예제가 낡으면 실패한다.
- 목킹은 트레이트로 의존성을 주입하는 설계에서 시작한다. 가짜 구현으로 상태를 검증하거나, mockall로 호출 인자와 횟수를 검증한다.
- proptest는 무작위 입력으로 속성을 검사하고, 실패하면 입력을 축소하며 시드를 회귀 파일에 남긴다.
- criterion은 신뢰 구간과 이전 실행 대비 변화를 보고하는 stable용 벤치마크 도구다. `black_box`로 상수 최적화를 막는다.
- cargo-nextest는 테스트마다 프로세스를 띄워 병렬로 실행하고(문서 테스트는 제외), cargo-llvm-cov는 LLVM 계측으로 커버리지를 잰다.

다음 글 [관측성과 배포](/2026/12/14/rust-observability-deployment/)에서는 테스트를 통과한 서버를 운영 환경에 내보내는 과정을 다룬다. 이 시리즈의 다른 글로 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/), [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/), [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/), [이터레이터와 클로저](/2026/12/07/rust-iterators-closures/), [async/await와 Tokio](/2026/12/07/rust-async-tokio/), [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/), [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/), [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/), [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/), [모듈과 Cargo](/2026/12/14/rust-modules-cargo/)가 있다.

## 참고 자료

- [The Rust Programming Language, 11장 Writing Automated Tests](https://doc.rust-lang.org/book/ch11-00-testing.html)
- [The rustdoc Book: Documentation tests](https://doc.rust-lang.org/rustdoc/write-documentation/documentation-tests.html)
- [The Cargo Book: cargo test](https://doc.rust-lang.org/cargo/commands/cargo-test.html), [Cargo Targets (tests, benches)](https://doc.rust-lang.org/cargo/reference/cargo-targets.html)
- [mockall 문서](https://docs.rs/mockall), [proptest book](https://proptest-rs.github.io/proptest/), [criterion.rs user guide](https://bheisler.github.io/criterion.rs/book/)
- [cargo-nextest](https://nexte.st/), [cargo-llvm-cov](https://github.com/taiki-e/cargo-llvm-cov)
- [JUnit 5 User Guide](https://junit.org/junit5/docs/current/user-guide/), [jqwik User Guide](https://jqwik.net/docs/current/user-guide.html), [JMH](https://github.com/openjdk/jmh)
