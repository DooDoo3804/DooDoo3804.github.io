---
title: "Rust 실전: Axum과 SQLx로 REST API 만들기"
subtitle: "라우팅, 추출자, 상태 공유, IntoResponse 에러 응답, tower 미들웨어, oneshot 테스트를 Spring Boot와 나란히"
layout: post
date: "2026-12-10"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, axum, sqlx, tokio, tower, tower-http, rest api, extractor, middleware, intoresponse, sqlite, migration, oneshot, spring boot, controlleradvice, mockmvc"
description: "Spring Boot 개발자를 위한 Rust Axum + SQLx REST API 실전. Router와 경로 파라미터, Path·Query·Json·State 추출자, Clone 가능한 AppState, SQLx 커넥션 풀·마이그레이션·query_as, thiserror와 IntoResponse로 만드는 JSON 에러 응답, 커스텀 JSON 거절 처리, from_fn 미들웨어와 tower-http TimeoutLayer, graceful shutdown, tower::ServiceExt::oneshot 통합 테스트와 가상 시간까지 실제로 실행한 예제와 Spring 대응표로 설명합니다."
series: "Rust 마스터"
series_order: 9
tags:
  - Rust
  - Axum
  - SQLx
  - Tokio
  - Spring
categories:
  - rust
---

## 들어가며

앞의 여덟 편은 언어를 다뤘다. 이번에는 백엔드 개발자가 실제로 만드는 것, REST API 서버를 처음부터 끝까지 만든다. 프레임워크는 Tokio 팀이 관리하는 [Axum](https://github.com/tokio-rs/axum), DB 접근은 [SQLx](https://github.com/launchbadge/sqlx)다.

Spring Boot에 익숙하다면 처음에 허전할 것이다. 컴포넌트 스캔도, `@Autowired`도, `@ControllerAdvice`도 없다. Axum은 그 자리를 **함수와 트레이트**로 채운다. 핸들러는 평범한 `async fn`이고, 요청에서 무엇을 꺼낼지는 인자 타입이 정하고, 에러가 어떤 HTTP 응답이 될지는 `IntoResponse` 구현이 정한다. 리플렉션이 없으니 연결이 틀리면 대부분 컴파일 에러로 드러난다.

이 글에서 앞 편의 내용은 다시 설명하지 않는다. `async`/`.await`와 Tokio 런타임은 [async/await와 Tokio](/2026/12/07/rust-async-tokio/), `thiserror`와 `?`는 [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#3-thiserror와-anyhow-직접-만들-것과-맡길-것), `#[derive(Serialize)]`가 만드는 코드는 [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/#32-serde의-derive-serialize가-만드는-것), 공유 상태에 `Arc`를 쓰는 이유는 [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/#8-스레드를-넘으면-arc-mutex-rwlock-atomic-lazylock)에서 다뤘다.

**실행 환경:** `rustc 1.98.1`, edition 2024, aarch64-apple-darwin. 크레이트는 `axum 0.8.9`(feature: `macros`), `tokio 1.54.1`(`full`, 테스트에서 `test-util`), `sqlx 0.9.1`(`runtime-tokio`, `sqlite`, `macros`, `migrate`), `tower 0.5.3`(`util`), `tower-http 0.7.1`(`timeout`), `serde 1.0.230`, `serde_json 1.0.157`, `thiserror 2.0.21`, 테스트용 `http-body-util 0.1.5`를 썼다. 별도 DB 서버 없이 SQLite(인메모리)로 실행했다. 서버는 `cargo run`으로 띄우고 `curl`로 호출했으며, 테스트는 `cargo test`로 돌렸고 `cargo clippy --all-targets -- -D warnings`를 통과했다. 출력의 처리 시간(µs)과 날짜는 실행할 때마다 다르다.

---

## 1. 먼저 대응표

글 전체의 지도다. 각 행을 아래에서 코드로 본다.

| Spring Boot | Axum + SQLx | 이 글 |
|---|---|---|
| `@RestController` + `@GetMapping("/users/{id}")` | `Router::new().route("/users/{id}", get(handler))` | 4절 |
| `@PathVariable`, `@RequestParam`, `@RequestBody` | 추출자 `Path<T>`, `Query<T>`, `Json<T>` | 5절 |
| `@Service`/`@Repository` 빈 주입 | `State<AppState>` (`Clone` 가능한 구조체) | 6절 |
| HikariCP `DataSource` | `SqlitePool` / `PgPool` (`sqlx::Pool`) | 7절 |
| `JdbcTemplate`, `RowMapper` | `sqlx::query_as` + `#[derive(FromRow)]` | 7절 |
| Flyway / Liquibase | `sqlx::migrate!()` + `migrations/*.sql` | 7절 |
| `@ControllerAdvice` + `@ExceptionHandler` | 에러 enum의 `IntoResponse` 구현 | 8절 |
| `MethodArgumentNotValidException`, `HttpMessageNotReadableException` 처리 | 추출자 거절(rejection)을 에러 타입으로 변환 | 8절 |
| `Filter`, `HandlerInterceptor`, Spring Security 필터 | `tower::Layer`, `axum::middleware::from_fn` | 9절 |
| `spring.mvc.async.request-timeout` 같은 타임아웃 설정 | `tower_http::timeout::TimeoutLayer` | 9절 |
| `server.shutdown=graceful` | `axum::serve(...).with_graceful_shutdown(...)` | 3절 |
| `MockMvc`, `@SpringBootTest` | `Router`를 `tower::ServiceExt::oneshot`으로 직접 호출 | 11절 |

---

## 2. 프로젝트 구성

```toml
[package]
name = "p9"
version = "0.1.0"
edition = "2024"

[dependencies]
axum = { version = "=0.8.9", features = ["macros"] }
tokio = { version = "=1.54.1", features = ["full"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
thiserror = "2"
sqlx = { version = "=0.9.1", default-features = false, features = ["runtime-tokio", "sqlite", "macros", "migrate"] }
tower = { version = "=0.5.3", features = ["util"] }
tower-http = { version = "=0.7.1", features = ["timeout"] }

[dev-dependencies]
http-body-util = "=0.1.5"
tokio = { version = "=1.54.1", features = ["test-util"] }
```

```text
p9/
├── Cargo.toml
├── migrations/
│   └── 20261210000000_create_users.sql
├── src/
│   ├── main.rs        # 설정 읽기, 서버 기동
│   ├── lib.rs         # AppState, DB 연결, 라우터 조립
│   ├── users.rs       # 핸들러
│   ├── error.rs       # AppError, AppJson
│   └── middleware.rs  # access_log, require_api_key
└── tests/
    └── api.rs         # 통합 테스트
```

Spring Boot 스타터처럼 "웹 + JSON + DB"를 한 번에 주는 의존성은 없고, 필요한 것을 하나씩 고른다. 역할은 이렇다.

- **tokio**: async 런타임. Axum은 그 위에서 돈다.
- **axum**: 라우팅, 추출자, 응답 변환. HTTP 처리 자체는 `hyper`가 한다.
- **tower / tower-http**: `Service`와 `Layer`라는 미들웨어 추상화(tower)와, 타임아웃·CORS·압축·트레이싱 같은 HTTP용 기성 미들웨어(tower-http). Axum은 자체 미들웨어 시스템을 만들지 않고 tower를 그대로 쓴다.
- **sqlx**: async SQL 클라이언트. ORM이 아니라 SQL을 직접 쓰고, 결과를 구조체로 매핑한다. JPA보다는 `JdbcTemplate`에 가깝다.

`lib.rs`와 `main.rs`를 나눈 것은 테스트 때문이다. 통합 테스트(`tests/`)는 라이브러리 크레이트만 가져다 쓸 수 있으므로, 라우터를 만드는 코드를 `lib.rs`에 둬야 테스트에서 같은 앱을 조립할 수 있다.

스키마는 마이그레이션 파일로 둔다. Flyway의 `V1__create_users.sql`과 같은 역할이다.

```sql
-- migrations/20261210000000_create_users.sql
CREATE TABLE users (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT    NOT NULL UNIQUE,
    name  TEXT    NOT NULL
);
```

---

## 3. main: 설정, 기동, graceful shutdown

```rust
// src/main.rs
use p9::{AppState, app, connect};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| "sqlite::memory:".into());
    let api_key = std::env::var("API_KEY").unwrap_or_else(|_| "dev-key".into());

    let db = connect(&db_url).await?;
    let state = AppState { db, api_key: api_key.into() };

    let listener = tokio::net::TcpListener::bind("127.0.0.1:3000").await?;
    println!("listening on {}", listener.local_addr()?);
    axum::serve(listener, app(state))
        .with_graceful_shutdown(async {
            tokio::signal::ctrl_c().await.ok();
            println!("shutdown signal received");
        })
        .await?;
    Ok(())
}
```

Spring Boot의 `SpringApplication.run()`이 하는 일(설정 읽기, 빈 생성, 내장 톰캣 기동)을 `main`에서 손으로 한다. 숨은 단계가 없어서 기동 순서가 코드 순서 그대로다.

- 설정은 환경 변수로 받았다. `application.yml`과 프로파일에 해당하는 것이 필요하면 `config`나 `figment` 크레이트를 쓰는데, 작은 서비스는 환경 변수와 `std::env::var`로 충분하다.
- `axum::serve`는 리스너와 `Router`를 받아 HTTP 서버를 돌린다.
- `with_graceful_shutdown`에 넘긴 future가 끝나면(여기서는 Ctrl+C) 새 연결을 받지 않고, 처리 중인 요청이 끝나기를 기다린 뒤 반환한다. 실행 중인 서버에 SIGINT를 보내자 마지막 로그로 `shutdown signal received`가 찍혔다(10절). Kubernetes에서 SIGTERM을 받으려면 `tokio::signal::unix::signal(SignalKind::terminate())`도 함께 기다리면 된다.

---

## 4. 라우팅과 상태: lib.rs

```rust
// src/lib.rs
pub mod error;
pub mod middleware;
pub mod users;

use std::sync::Arc;
use std::time::Duration;

use axum::{
    Router,
    http::StatusCode,
    middleware::{from_fn, from_fn_with_state},
    routing::{get, post},
};
use sqlx::SqlitePool;
use sqlx::sqlite::SqlitePoolOptions;
use tower_http::timeout::TimeoutLayer;

#[derive(Clone)]
pub struct AppState {
    pub db: SqlitePool,
    pub api_key: Arc<str>,
}

pub async fn connect(url: &str) -> Result<SqlitePool, sqlx::Error> {
    let pool = SqlitePoolOptions::new()
        .max_connections(1) // sqlite::memory:는 커넥션마다 별개의 DB라 하나로 고정한다
        .idle_timeout(None)
        .max_lifetime(None)
        .connect(url)
        .await?;
    sqlx::migrate!().run(&pool).await?; // migrations/*.sql을 컴파일 시점에 바이너리에 포함
    Ok(pool)
}

pub fn app(state: AppState) -> Router {
    // 쓰기 라우트에만 인증 미들웨어를 건다
    let writes = Router::new()
        .route("/users", post(users::create_user))
        .route("/users/{id}", axum::routing::delete(users::delete_user))
        .route_layer(from_fn_with_state(state.clone(), middleware::require_api_key));

    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/users", get(users::list_users))
        .route("/users/{id}", get(users::get_user))
        .merge(writes)
        .layer(TimeoutLayer::with_status_code(StatusCode::REQUEST_TIMEOUT, Duration::from_secs(5)))
        .layer(from_fn(middleware::access_log))
        .with_state(state)
}
```

**라우팅.** `route(경로, 메서드 라우터)`로 등록한다. `get(...)`, `post(...)`가 메서드 라우터이고, 같은 경로에 `get(a).post(b)`처럼 이어 붙일 수도 있다. 경로 파라미터는 Axum 0.8부터 `{id}` 문법이다(0.7까지는 `:id`). 어노테이션을 스캔하는 대신 라우트 표가 한 함수에 모여 있어, Spring에서 `/actuator/mappings`로 확인하던 정보를 코드에서 바로 읽을 수 있다.

**`merge`와 `route_layer`.** 쓰기 라우트만 모은 `Router`를 따로 만들고 `route_layer`로 인증 미들웨어를 건 다음 `merge`로 합쳤다. 같은 `/users`에 `GET`(공개)과 `POST`(인증)가 섞여 있어도, 합쳐질 때 메서드별로 병합된다. Spring Security에서 `requestMatchers(HttpMethod.POST, "/users").authenticated()`로 표현하던 것을 라우터 구조로 표현한 셈이다.

**`with_state`.** 라우터 전체에 `AppState`를 주입한다. 핸들러는 `State<AppState>` 인자로 꺼내 쓴다(5절). 상태 타입이 맞지 않는 핸들러를 등록하면 컴파일 에러다. Spring에서 빈이 없을 때 기동 중 `NoSuchBeanDefinitionException`이 나는 것과 달리, 빌드 단계에서 걸린다.

**`AppState`는 `Clone`이어야 한다.** Axum은 요청마다 상태를 복제해 핸들러에 넘긴다. 그래서 복제가 싸야 한다. `SqlitePool`(sqlx의 `Pool`)은 내부가 `Arc`라 복제해도 커넥션 풀은 하나이고 참조 카운트만 오른다. API 키를 `String`이 아니라 `Arc<str>`로 둔 것도 같은 이유다. 요청마다 문자열을 복사하지 않는다. 바뀌는 상태(캐시, 카운터)가 필요하면 `Arc<RwLock<...>>`이나 Atomic 필드를 추가한다. 상태 구조체가 곧 Spring 컨테이너의 "싱글턴 빈 모음"인데, 누가 무엇을 쓰는지 타입으로 드러난다.

**인메모리 SQLite 주의점.** `sqlite::memory:`는 커넥션마다 별도의 빈 DB가 생긴다. 커넥션이 둘이면 한쪽에서 만든 테이블이 다른 쪽에 없다. 그래서 커넥션을 하나로 고정하고, 유휴 시간·최대 수명으로 커넥션이 닫혀 DB가 사라지지 않도록 둘 다 끄었다. 파일 DB(`DATABASE_URL=sqlite://app.db?mode=rwc`)나 PostgreSQL(`PgPoolOptions`, `postgres://...`)에서는 이 설정이 필요 없고 `max_connections`를 HikariCP의 `maximumPoolSize`처럼 정하면 된다. PostgreSQL로 바꾸면 SQL의 바인드 자리표시자가 `?`에서 `$1`로 바뀐다.

**`sqlx::migrate!()`**는 매크로다. 컴파일할 때 `migrations/` 디렉터리의 SQL을 읽어 바이너리에 넣고, `run`이 기동 시점에 아직 적용되지 않은 것만 실행한다. 적용 이력은 DB의 `_sqlx_migrations` 테이블에 남는다. Flyway의 `flyway_schema_history`와 같은 구조다.

---

## 5. 핸들러와 추출자

```rust
// src/users.rs
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::error::{AppError, AppJson};

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct User {
    pub id: i64,
    pub email: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateUser {
    pub email: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct ListParams {
    #[serde(default = "default_limit")]
    pub limit: i64,
    #[serde(default)]
    pub offset: i64,
}

fn default_limit() -> i64 {
    20
}

pub async fn create_user(
    State(state): State<AppState>,
    AppJson(input): AppJson<CreateUser>,
) -> Result<(StatusCode, AppJson<User>), AppError> {
    let email = input.email.trim().to_lowercase();
    if !email.contains('@') {
        return Err(AppError::Validation(format!("invalid email: {email}")));
    }
    if input.name.trim().is_empty() {
        return Err(AppError::Validation("name must not be empty".into()));
    }

    let user = sqlx::query_as::<_, User>(
        "INSERT INTO users (email, name) VALUES (?, ?) RETURNING id, email, name",
    )
    .bind(&email)
    .bind(input.name.trim())
    .fetch_one(&state.db)
    .await
    .map_err(|e| match e {
        sqlx::Error::Database(db) if db.is_unique_violation() => AppError::Conflict(email.clone()),
        other => AppError::Db(other),
    })?;

    Ok((StatusCode::CREATED, AppJson(user)))
}

pub async fn get_user(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<AppJson<User>, AppError> {
    let user = sqlx::query_as::<_, User>("SELECT id, email, name FROM users WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound(id))?;
    Ok(AppJson(user))
}

pub async fn list_users(
    State(state): State<AppState>,
    Query(params): Query<ListParams>,
) -> Result<AppJson<Vec<User>>, AppError> {
    let limit = params.limit.clamp(1, 100);
    let users = sqlx::query_as::<_, User>(
        "SELECT id, email, name FROM users ORDER BY id LIMIT ? OFFSET ?",
    )
    .bind(limit)
    .bind(params.offset.max(0))
    .fetch_all(&state.db)
    .await?;
    Ok(AppJson(users))
}

pub async fn delete_user(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, AppError> {
    let result = sqlx::query("DELETE FROM users WHERE id = ?")
        .bind(id)
        .execute(&state.db)
        .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound(id));
    }
    Ok(StatusCode::NO_CONTENT)
}
```

### 5.1 추출자는 인자 타입이다

Spring MVC는 `@PathVariable Long id`처럼 어노테이션을 보고 런타임에 `HandlerMethodArgumentResolver`가 값을 채운다. Axum은 **인자 타입 자체**가 추출 방법이다. `Path<i64>`는 "경로 파라미터를 `i64`로", `Query<ListParams>`는 "쿼리 문자열을 serde로 `ListParams`에", `State<AppState>`는 "라우터 상태를"이라는 뜻이다. `Path(id): Path<i64>`는 인자 자리에서 바로 구조 분해하는 패턴이다.

각 추출자는 `FromRequestParts`(헤더·경로·쿼리처럼 본문이 아닌 부분) 또는 `FromRequest`(본문을 소비) 트레이트를 구현한 타입이다. 규칙이 하나 있다. **본문을 소비하는 추출자는 마지막 인자 하나만** 가능하다. 본문은 스트림이라 한 번만 읽을 수 있기 때문이다. `create_user`에서 `AppJson`이 마지막에 있는 이유다. 순서를 바꾸면 핸들러가 `Handler` 트레이트를 구현하지 못한다는 컴파일 에러가 나는데, 메시지가 장황하므로 `#[axum::debug_handler]`를 핸들러에 붙이면 원인을 짚어 준다(`macros` feature).

추출에 실패하면 핸들러는 호출되지 않고 추출자의 **거절(rejection)** 응답이 바로 나간다. `/users/abc`의 `Path<i64>`, `?limit=abc`의 `Query`, 필드가 빠진 JSON이 그렇다. 실제 응답은 10절에서 본다.

### 5.2 반환 타입도 트레이트다

핸들러는 `IntoResponse`를 구현한 무엇이든 반환할 수 있다. `&'static str`(`/health`), `StatusCode`(`delete_user`의 204), `(StatusCode, AppJson<User>)` 튜플(201과 본문), 그리고 `Result<T, E>`(둘 다 `IntoResponse`이면). Spring의 `ResponseEntity.status(201).body(user)`가 `(StatusCode::CREATED, AppJson(user))` 튜플이다.

`Result`를 반환하니 핸들러 안에서 `?`를 쓴다. `fetch_optional(...).await?`의 `?`는 `sqlx::Error`를 `AppError::Db`로 바꿔(`#[from]`) 반환하고, `.ok_or(AppError::NotFound(id))?`는 `None`을 404용 에러로 바꾼다. Spring에서 서비스가 `EntityNotFoundException`을 던지고 `@ControllerAdvice`가 잡던 흐름이, 반환 타입을 따라 흐르는 값이 됐다.

---

## 6. SQLx로 DB 다루기

핸들러 안의 SQL을 따로 보자.

- **`query_as::<_, User>(sql)`**: 결과 행을 `User`로 매핑한다. `#[derive(sqlx::FromRow)]`가 컬럼 이름과 필드 이름을 맞춰 주는 `RowMapper` 역할을 한다. 컬럼이 없거나 타입이 안 맞으면 실행 시점에 `sqlx::Error::ColumnNotFound`/`ColumnDecode`가 난다.
- **`.bind(value)`**: `?` 자리에 순서대로 값을 바인딩한다. 문자열을 이어 붙여 SQL을 만들지 않으므로 SQL 인젝션이 없다. `PreparedStatement.setString`과 같다.
- **`fetch_one` / `fetch_optional` / `fetch_all` / `execute`**: 결과가 정확히 한 행 / 0~1행(`Option`) / 여러 행(`Vec`) / 행 없음(`rows_affected`). `fetch_one`은 행이 없으면 `RowNotFound` 에러이므로, "없을 수 있는" 조회에는 `fetch_optional`을 쓰고 `None`을 도메인 에러(404)로 바꾸는 편이 의도가 분명하다.
- **`RETURNING`**: INSERT한 행을 바로 돌려받는다. SQLite 3.35+와 PostgreSQL이 지원한다. JPA의 `save()`가 ID를 채워 주던 일을 SQL 한 줄로 한다.
- **유일 제약 위반**: `sqlx::Error::Database(db)`의 `db.is_unique_violation()`으로 드라이버에 상관없이 판별해 409로 바꿨다. Spring의 `DataIntegrityViolationException`을 잡아 분기하던 일이다.

이 글은 런타임에 SQL을 넘기는 `query_as` 함수를 썼다. SQLx의 대표 기능인 **`query!`/`query_as!` 매크로**는 컴파일할 때 실제 DB(또는 `cargo sqlx prepare`로 저장해 둔 쿼리 메타데이터)에 SQL을 보내 문법, 컬럼 이름과 타입, NULL 가능 여부를 검사하고 결과 타입까지 만든다([매크로와 unsafe](/2026/12/07/rust-macros-unsafe/#33-속성-매크로와-함수형-매크로)의 함수형 매크로). 오타 난 컬럼명이 빌드 에러가 되는 대신, 빌드 환경에 `DATABASE_URL`이나 `.sqlx` 디렉터리가 필요하다. 이 글의 예제는 DB 없이 빌드되도록 함수 버전을 썼고 매크로 버전은 실행해 보지 않았다.

트랜잭션은 `let mut tx = state.db.begin().await?;`로 시작해 쿼리에 `&mut *tx`를 넘기고 `tx.commit().await?`로 끝낸다. `commit` 없이 `tx`가 drop되면 롤백된다. `@Transactional`의 "예외가 나면 롤백"이, `?`로 일찍 반환하면 `tx`가 drop되며 롤백되는 RAII로 바뀐 것이다(이 부분도 이 글에서는 실행하지 않았다).

---

## 7. 에러 응답: IntoResponse가 @ControllerAdvice다

```rust
// src/error.rs
use axum::{
    Json,
    extract::{FromRequest, rejection::JsonRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("user {0} not found")]
    NotFound(i64),
    #[error("email already exists: {0}")]
    Conflict(String),
    #[error("{0}")]
    Validation(String),
    #[error("missing or invalid api key")]
    Unauthorized,
    #[error(transparent)]
    BadJson(#[from] JsonRejection),
    #[error(transparent)]
    Db(#[from] sqlx::Error),
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let status = match &self {
            AppError::NotFound(_) => StatusCode::NOT_FOUND,
            AppError::Conflict(_) => StatusCode::CONFLICT,
            AppError::Validation(_) => StatusCode::BAD_REQUEST,
            AppError::Unauthorized => StatusCode::UNAUTHORIZED,
            AppError::BadJson(rejection) => rejection.status(),
            AppError::Db(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        let message = match &self {
            AppError::Db(e) => {
                eprintln!("db error: {e}"); // 내부 원인은 로그로만 남긴다
                "internal server error".to_string()
            }
            other => other.to_string(),
        };
        (status, Json(json!({ "error": message }))).into_response()
    }
}

/// axum::Json과 같지만, 거절(rejection)을 AppError로 바꿔 JSON 에러 응답을 낸다
#[derive(FromRequest)]
#[from_request(via(Json), rejection(AppError))]
pub struct AppJson<T>(pub T);

impl<T: serde::Serialize> IntoResponse for AppJson<T> {
    fn into_response(self) -> Response {
        Json(self.0).into_response()
    }
}
```

- **도메인 에러 → 상태 코드 매핑이 `match` 하나에 모여 있다.** `@ExceptionHandler` 메서드 여러 개를 하나의 `match`로 바꾼 것이고, enum에 변형을 추가하고 매핑을 빠뜨리면 컴파일 에러(E0004)가 난다. Spring에서 새 예외 클래스를 만들고 핸들러를 안 만들면 조용히 500이 되는 것과 대비된다.
- **DB 에러는 내용을 숨긴다.** `sqlx::Error`의 메시지에는 SQL이나 스키마 정보가 들어 있을 수 있으므로 응답에는 일반 문구만 내고 원인은 로그로 남긴다. 실무에서는 `eprintln!` 대신 `tracing::error!`를 쓴다.
- **`AppJson`은 거절을 우리 형식으로 바꾸는 추출자다.** 기본 `axum::Json`의 거절 응답은 평문이다. `#[derive(FromRequest)]`와 `#[from_request(via(Json), rejection(AppError))]`는 "`Json`으로 추출하되, 실패하면 그 거절을 `AppError`로 변환하라"는 뜻이고, `BadJson(#[from] JsonRejection)`이 그 변환을 제공한다. 상태 코드는 `rejection.status()`로 Axum이 정한 것(400/415/422)을 그대로 쓴다. Spring에서 `HttpMessageNotReadableException`과 `HttpMediaTypeNotSupportedException`을 `@ControllerAdvice`로 잡아 공통 에러 포맷으로 바꾸던 일이다. Axum 문서의 error-handling 예제도 같은 방식을 쓴다.

이 글에서는 `Json`만 감쌌기 때문에 `Path`와 `Query`의 거절은 여전히 기본 평문 응답이다(10절의 `/users/abc`). 모든 에러를 JSON으로 통일하려면 같은 방식으로 `AppPath`, `AppQuery`를 만든다.

---

## 8. 미들웨어: tower Layer

```rust
// src/middleware.rs
use std::time::Instant;

use axum::{
    extract::{Request, State},
    middleware::Next,
    response::{IntoResponse, Response},
};

use crate::AppState;
use crate::error::AppError;

/// 모든 요청: 메서드, 경로, 상태 코드, 처리 시간을 남긴다
pub async fn access_log(req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_owned();
    let start = Instant::now();

    let res = next.run(req).await; // 안쪽 레이어와 핸들러를 실행

    println!("{method} {path} -> {} ({}us)", res.status().as_u16(), start.elapsed().as_micros());
    res
}

/// 쓰기 API: x-api-key 헤더를 검사하고, 틀리면 핸들러까지 가지 않고 401을 돌려준다
pub async fn require_api_key(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let ok = req
        .headers()
        .get("x-api-key")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|key| key == state.api_key.as_ref());
    if !ok {
        return AppError::Unauthorized.into_response();
    }
    next.run(req).await
}
```

**`from_fn` 미들웨어**는 `(Request, Next) -> Response` 모양의 async 함수다. `next.run(req).await` 앞은 요청 전처리, 뒤는 응답 후처리다. 서블릿 `Filter.doFilter(request, response, chain)`에서 `chain.doFilter()` 앞뒤에 코드를 쓰던 것과 같은 구조이고, `next.run`을 부르지 않고 응답을 반환하면 체인이 끊긴다(`require_api_key`의 401). 미들웨어도 추출자를 앞쪽 인자로 받을 수 있어서, `from_fn_with_state`로 만들면 `State<AppState>`를 꺼낼 수 있다.

**`layer`와 `route_layer`.** `Router::layer`는 매칭되는 라우트가 없을 때의 404 응답까지 포함한 라우터 전체를 감싸고, `route_layer`는 **매칭된 라우트에만** 적용된다. 인증을 `route_layer`로 건 이유다. `layer`로 걸었다면 존재하지 않는 경로에도 401이 났을 것이다. 다만 경로는 맞고 메서드가 틀린 경우(`PUT /users/2`)는 매칭으로 취급되어 인증이 먼저 돈다. 10절의 마지막 요청이 405가 아니라 401을 받은 이유다. Spring Security도 인증 필터가 디스패처보다 앞에 있으므로 인증 없는 요청은 같은 상황에서 401을 받는다.

**순서.** `.layer(A).layer(B)`는 B가 A를 감싼다. 나중에 추가한 레이어가 바깥쪽이고, 요청은 바깥에서 안으로, 응답은 안에서 밖으로 지난다. 위 코드는 `TimeoutLayer` 다음에 `access_log`를 추가했으므로 `access_log`가 가장 바깥이다. 그래서 타임아웃으로 생긴 408 응답도 로그에 찍힌다. 반대로 두면 타임아웃이 로그 미들웨어의 시간까지 포함해 잰다. 여러 레이어를 위에서 아래 순서로 읽히게 쓰고 싶으면 `tower::ServiceBuilder`로 묶는다. Spring에서 `@Order`나 `FilterRegistrationBean.setOrder`로 정하던 것이 등록 순서로 정해진다.

**tower-http의 기성 레이어.** `TimeoutLayer::with_status_code(408, 5초)`는 핸들러가 5초 안에 끝나지 않으면 그 future를 drop하고(취소는 drop이다, [async/await와 Tokio](/2026/12/07/rust-async-tokio/#7-join과-select-취소는-drop이다)) 408을 돌려준다. 같은 크레이트에 `CorsLayer`, `CompressionLayer`, `TraceLayer`(`tracing` 연동 요청 로그), `RequestBodyLimitLayer` 등이 있다. 이 레이어들은 tower의 `Service` 트레이트 위에 있으므로 Axum 전용이 아니라 hyper·tonic(gRPC) 서버에도 그대로 쓴다.

---

## 9. 실행해 보기

`cargo run`으로 띄우고 다른 터미널에서 `curl`로 호출했다. 응답 본문 뒤의 `[...]`는 `curl -w ' [%{http_code}]'`로 붙인 상태 코드다.

```text
$ curl -s -i http://127.0.0.1:3000/health
HTTP/1.1 200 OK
content-type: text/plain; charset=utf-8
content-length: 2
date: Thu, 10 Dec 2026 08:04:05 GMT

ok

$ curl -s -X POST http://127.0.0.1:3000/users -H 'content-type: application/json' -H 'x-api-key: dev-key' \
    -d '{"email":"Kim@Example.com","name":"kim"}'
{"id":1,"email":"kim@example.com","name":"kim"}

$ curl -s -X POST http://127.0.0.1:3000/users -H 'content-type: application/json' -H 'x-api-key: dev-key' \
    -d '{"email":"lee@example.com","name":"lee"}'
{"id":2,"email":"lee@example.com","name":"lee"}
```

이메일은 소문자로 정규화되어 저장됐다. 실패 경로를 하나씩 찔러 보자.

```text
# 같은 이메일 다시 → 유일 제약 위반 → 409
{"error":"email already exists: kim@example.com"} [409]

# x-api-key 없이 POST → 미들웨어에서 401, 핸들러는 실행되지 않음
{"error":"missing or invalid api key"} [401]

# name 필드 누락 → JsonRejection → 422
{"error":"Failed to deserialize the JSON body into the target type: missing field `name` at line 1 column 28"} [422]

# 깨진 JSON ('{"email":"park@example.com",') → 400
{"error":"Failed to parse the request body as JSON: EOF while parsing a value at line 1 column 28"} [400]

# content-type 헤더 없음 → 415
{"error":"Expected request with `Content-Type: application/json`"} [415]

# 형식은 맞지만 도메인 검증 실패 ('{"email":"park","name":"park"}') → 400
{"error":"invalid email: park"} [400]
```

JSON 관련 실패 세 가지가 400/415/422로 갈렸고, 모두 `AppJson` 덕분에 `{"error": ...}` 형식이다. 조회와 삭제다.

```text
$ curl -s "http://127.0.0.1:3000/users?limit=1&offset=1"
[{"id":2,"email":"lee@example.com","name":"lee"}]

$ curl -s -w ' [%{http_code}]' "http://127.0.0.1:3000/users?limit=abc"
Failed to deserialize query string: limit: invalid digit found in string [400]

$ curl -s -w ' [%{http_code}]' http://127.0.0.1:3000/users/1
{"id":1,"email":"kim@example.com","name":"kim"} [200]

$ curl -s -w ' [%{http_code}]' http://127.0.0.1:3000/users/abc
Invalid URL: Cannot parse `abc` to a `i64` [400]

$ curl -s -w ' [%{http_code}]' -X DELETE http://127.0.0.1:3000/users/1 -H 'x-api-key: dev-key'
 [204]

$ curl -s -w ' [%{http_code}]' http://127.0.0.1:3000/users/1
{"error":"user 1 not found"} [404]

$ curl -s -w ' [%{http_code}]' -X PUT http://127.0.0.1:3000/users/2
{"error":"missing or invalid api key"} [401]
```

`Query`와 `Path`의 거절은 감싸지 않았으므로 평문이다(7절). 서버 쪽 `access_log` 출력은 이랬다. 마지막 줄은 Ctrl+C에 해당하는 SIGINT를 보낸 뒤 graceful shutdown 블록이 찍은 것이다.

```text
listening on 127.0.0.1:3000
GET /health -> 200 (27us)
POST /users -> 201 (227us)
POST /users -> 201 (108us)
POST /users -> 409 (122us)
POST /users -> 401 (15us)
POST /users -> 422 (36us)
POST /users -> 400 (26us)
POST /users -> 415 (19us)
POST /users -> 400 (26us)
GET /users -> 200 (167us)
GET /users -> 400 (14us)
GET /users/1 -> 200 (119us)
GET /users/abc -> 400 (11us)
DELETE /users/1 -> 204 (114us)
GET /users/1 -> 404 (86us)
PUT /users/2 -> 401 (14us)
shutdown signal received
```

401 응답의 처리 시간이 DB를 거친 요청보다 한 자릿수 작다. 인증 미들웨어에서 끊겨 핸들러와 DB까지 가지 않았다는 뜻이다(debug 빌드, 수치는 실행마다 다르다).

---

## 10. 테스트: 소켓 없이 Router를 직접 호출하기

Axum의 `Router`는 tower의 `Service`다. 그래서 서버를 띄우지 않고 `Request`를 만들어 `oneshot`으로 한 번 호출하고 `Response`를 받을 수 있다. `MockMvc`와 같은 위치인데, 목(mock)이 아니라 운영과 같은 라우터·미들웨어·핸들러·DB 코드를 그대로 지난다.

```rust
// tests/api.rs
use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use p9::{AppState, app, connect};
use serde_json::{Value, json};
use tower::ServiceExt; // oneshot

async fn test_app() -> Router {
    let db = connect("sqlite::memory:").await.unwrap(); // 테스트마다 새 DB
    app(AppState { db, api_key: "test-key".into() })
}

async fn send(app: &Router, req: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(req).await.unwrap(); // 소켓 없이 Router를 서비스로 직접 호출
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let body = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap() };
    (status, body)
}

fn post_user(body: Value, key: Option<&str>) -> Request<Body> {
    let mut b = Request::post("/users").header("content-type", "application/json");
    if let Some(k) = key {
        b = b.header("x-api-key", k);
    }
    b.body(Body::from(body.to_string())).unwrap()
}

#[tokio::test]
async fn create_then_get() {
    let app = test_app().await;
    let (status, created) = send(&app, post_user(json!({"email": "Kim@Example.com", "name": "kim"}), Some("test-key"))).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(created["email"], "kim@example.com");

    let id = created["id"].as_i64().unwrap();
    let (status, fetched) = send(&app, Request::get(format!("/users/{id}")).body(Body::empty()).unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fetched, created);
}

#[tokio::test]
async fn duplicate_email_is_409() {
    let app = test_app().await;
    let body = json!({"email": "lee@example.com", "name": "lee"});
    send(&app, post_user(body.clone(), Some("test-key"))).await;
    let (status, err) = send(&app, post_user(body, Some("test-key"))).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(err, json!({"error": "email already exists: lee@example.com"}));
}

#[tokio::test]
async fn write_without_api_key_is_401() {
    let app = test_app().await;
    let (status, _) = send(&app, post_user(json!({"email": "a@b.c", "name": "a"}), None)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn missing_field_is_422_json() {
    let app = test_app().await;
    let (status, err) = send(&app, post_user(json!({"email": "a@b.c"}), Some("test-key"))).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(err["error"].as_str().unwrap().contains("missing field `name`"));
}

#[tokio::test(start_paused = true)] // 가상 시간: sleep이 실제로 기다리지 않고 시계를 앞으로 돌린다
async fn slow_handler_times_out_408() {
    use axum::routing::get;
    use std::time::Duration;
    use tower_http::timeout::TimeoutLayer;

    let app = Router::new()
        .route("/slow", get(|| async {
            tokio::time::sleep(Duration::from_secs(10)).await;
            "done"
        }))
        .layer(TimeoutLayer::with_status_code(StatusCode::REQUEST_TIMEOUT, Duration::from_secs(5)));
    let res = app.oneshot(Request::get("/slow").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(res.status(), StatusCode::REQUEST_TIMEOUT);
}

#[tokio::test]
async fn unknown_user_is_404() {
    let app = test_app().await;
    let (status, err) = send(&app, Request::get("/users/999").body(Body::empty()).unwrap()).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(err["error"], "user 999 not found");
}
```

```text
$ cargo test --test api
(중략)
running 6 tests
test slow_handler_times_out_408 ... ok
test write_without_api_key_is_401 ... ok
test missing_field_is_422_json ... ok
test unknown_user_is_404 ... ok
test create_then_get ... ok
test duplicate_email_is_409 ... ok

test result: ok. 6 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s
```

- **테스트마다 새 인메모리 DB.** `test_app()`이 매번 `sqlite::memory:`에 연결하고 마이그레이션을 돌리므로 테스트끼리 데이터가 섞이지 않는다. `cargo test`는 테스트를 기본적으로 병렬 실행하는데, 각자 DB가 따로라 문제없다. Spring의 `@Transactional` 롤백 테스트나 `@DirtiesContext` 없이 격리가 된다. PostgreSQL을 쓴다면 `#[sqlx::test]` 속성이 테스트마다 임시 DB를 만들어 준다(이 글에서는 쓰지 않았다).
- **`app.clone().oneshot(req)`**: `oneshot`은 서비스를 소비하므로 복제해서 쓴다. `Router` 복제는 내부가 `Arc`라 싸다.
- **본문 읽기**: 응답 본문은 스트림이라 `http_body_util::BodyExt::collect`로 모아서 바이트로 바꾼다.
- **`start_paused = true`**: Tokio의 가상 시간이다. 시간이 멈춘 상태로 시작하고, 모든 태스크가 타이머를 기다리면 런타임이 시계를 다음 타이머까지 바로 돌린다. 그래서 "10초 걸리는 핸들러에 5초 타임아웃"을 검증하는 테스트가 실제로 5초를 기다리지 않는다. 6개 테스트 전체가 0.01초에 끝났다. `tokio`의 `test-util` feature가 필요하다.

---

## 11. Spring Boot에서 넘어올 때 달라지는 감각

- **연결 오류가 기동이 아니라 빌드에서 난다.** 상태 타입이 안 맞는 핸들러, 본문 추출자 두 개, `IntoResponse`가 없는 반환 타입은 컴파일되지 않는다. 대신 그 에러 메시지가 제네릭 트레이트 바운드 형태라 처음엔 읽기 어렵다. `#[axum::debug_handler]`를 붙여 본다.
- **블로킹 호출을 조심한다.** 핸들러는 Tokio 워커 스레드에서 돈다. 동기 DB 드라이버, 무거운 해싱, 동기 파일 I/O를 핸들러에서 그대로 부르면 다른 요청까지 멈춘다. SQLx처럼 async 드라이버를 쓰고, 어쩔 수 없는 동기 작업은 `spawn_blocking`으로 보낸다([async/await와 Tokio](/2026/12/07/rust-async-tokio/#10-블로킹-작업-spawn_blocking)). 요청마다 스레드를 주는 톰캣 모델과 가장 크게 다른 점이다.
- **생태계는 조립식이다.** 검증(`validator`/`garde`), 설정(`config`), 로깅(`tracing` + `tracing-subscriber` + `TraceLayer`), OpenAPI 문서(`utoipa`), 인증(JWT 크레이트 + 미들웨어)을 각각 고른다. Spring Boot 스타터만큼 한 번에 맞춰지지 않는 대신, 무엇이 들어 있는지 `Cargo.toml`에 전부 보인다.
- **ORM이 기본이 아니다.** SQLx는 SQL을 직접 쓴다. JPA의 지연 로딩, 더티 체킹, 영속성 컨텍스트가 없으므로 N+1 같은 문제가 숨지 않는 대신 조인과 매핑을 직접 쓴다. ORM이 필요하면 SeaORM이나 Diesel이 있다.

---

## 정리

- Axum 앱은 `Router` 하나다. 경로와 메서드 라우터를 `route`로 등록하고(0.8부터 `{id}` 문법), `merge`로 합치며, `with_state`로 상태를 주입한다.
- 추출자는 인자 타입이다. `Path`, `Query`, `State`는 요청의 일부를, `Json`처럼 본문을 소비하는 추출자는 마지막 인자 하나만 가능하다. 실패하면 핸들러 대신 거절 응답이 나간다.
- `AppState`는 요청마다 복제되므로 싸게 복제되도록 만든다. SQLx의 `Pool`은 내부가 `Arc`다.
- SQLx는 `query_as` + `FromRow`로 SQL 결과를 구조체에 매핑하고, `migrate!()`가 Flyway 역할을 한다. `query!` 매크로는 컴파일 시점에 SQL을 검사한다.
- 에러는 `thiserror` enum + `IntoResponse` 구현 하나로 상태 코드와 JSON 본문을 정한다. `#[from_request(via(Json), rejection(AppError))]`로 추출 실패도 같은 형식으로 바꾼다.
- 미들웨어는 tower 레이어다. `from_fn`이 서블릿 필터 역할을 하고, 나중에 추가한 레이어가 바깥이다. `route_layer`는 매칭된 라우트에만 적용된다.
- `Router`는 `Service`이므로 `oneshot`으로 소켓 없이 통합 테스트한다. 테스트마다 인메모리 DB를 새로 만들고, 시간 관련 동작은 `start_paused`로 기다리지 않고 검증한다.

"Rust 마스터" 시리즈는 여기까지다. 처음부터 읽으려면 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/)에서 시작하면 되고, 나머지 글은 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/), [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/), [이터레이터와 클로저](/2026/12/07/rust-iterators-closures/), [async/await와 Tokio](/2026/12/07/rust-async-tokio/), [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/), [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/), [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/)다.

## 참고 자료

- [axum 0.8.9 문서](https://docs.rs/axum/0.8.9/axum/) (특히 `extract`, `middleware`, `error_handling` 모듈)
- [axum 저장소의 examples 디렉터리](https://github.com/tokio-rs/axum/tree/main/examples)
- [SQLx 문서](https://docs.rs/sqlx), [SQLx README](https://github.com/launchbadge/sqlx)
- [tower 문서](https://docs.rs/tower), [tower-http 문서](https://docs.rs/tower-http)
- [Tokio 문서: `tokio::test`의 `start_paused`](https://docs.rs/tokio/1.54.1/tokio/attr.test.html)
- [Spring Framework 문서: Web MVC](https://docs.spring.io/spring-framework/reference/web/webmvc.html)
