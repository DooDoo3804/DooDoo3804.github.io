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

앞의 여덟 편은 언어를 다뤘다. 이번에는 REST API 서버를 처음부터 끝까지 만든다. 프레임워크는 [Axum](https://github.com/tokio-rs/axum), DB 접근은 [SQLx](https://github.com/launchbadge/sqlx)다.

Axum에는 컴포넌트 스캔도, `@Autowired`도, `@ControllerAdvice`도 없다. 그 자리를 **함수와 트레이트**가 채운다. 요청에서 무엇을 꺼낼지는 핸들러의 인자 타입이, 에러가 어떤 응답이 될지는 `IntoResponse` 구현이 정한다. 리플렉션이 없으니 연결이 틀리면 대부분 컴파일 에러로 드러난다.

앞 편 내용은 다시 설명하지 않는다: [async와 Tokio](/2026/12/07/rust-async-tokio/), [thiserror와 ?](/2026/12/07/rust-error-handling-concurrency/#3-thiserror와-anyhow-직접-만들-것과-맡길-것), [serde derive](/2026/12/07/rust-macros-unsafe/#32-serde의-deriveserialize가-만드는-것), [공유 상태의 Arc](/2026/12/10/rust-smart-pointers/#8-스레드를-넘으면-arc-mutex-rwlock-atomic-lazylock).

**실행 환경:**

- `rustc 1.98.1`, edition 2024, aarch64-apple-darwin
- 크레이트 버전과 feature는 2절의 Cargo.toml 그대로다. 잠금 파일 기준으로 serde는 1.0.230, serde_json은 1.0.157, thiserror는 2.0.21이 쓰였다.
- DB는 별도 서버 없이 SQLite 인메모리로 실행했다.
- 서버는 `cargo run`으로 띄워 curl로 호출했고, 테스트는 `cargo test`로 돌렸다. clippy(`--all-targets -D warnings`)도 통과했다.
- 출력의 처리 시간(µs)과 날짜는 실행할 때마다 다르다.

---

## 1. 먼저 대응표

글 전체의 지도다. 각 행을 아래에서 코드로 본다.

| Spring Boot | Axum + SQLx |
|---|---|
| `@RestController`, `@GetMapping` | `Router::route(path, get(h))` (4절) |
| `@PathVariable`, `@RequestParam`, `@RequestBody` | `Path<T>`, `Query<T>`, `Json<T>` (5절) |
| 빈 주입 | `State<AppState>` (4·5절) |
| HikariCP `DataSource` | `sqlx::Pool` (4·6절) |
| `JdbcTemplate`, `RowMapper` | `query_as` + `FromRow` (6절) |
| Flyway | `sqlx::migrate!()` (4절) |
| `@ControllerAdvice` | 에러 타입의 `IntoResponse` (7절) |
| 요청 본문 변환 예외 처리 | 추출자 거절 → 에러 타입 (7절) |
| `Filter`, `HandlerInterceptor` | tower `Layer`, `from_fn` (8절) |
| 요청 타임아웃: 직접 대응 없음 (서블릿 필터, Resilience4j `TimeLimiter`) | `TimeoutLayer` (8절) |
| `server.shutdown=graceful` | `with_graceful_shutdown` (3절) |
| `MockMvc` | `Router` + `oneshot` (10절) |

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

소스는 기동, 라우터 조립, 핸들러, 에러, 미들웨어 파일로 나눴다. 스타터 같은 묶음 의존성은 없고 하나씩 고른다.

- **tokio**와 **axum**: async 런타임과, 그 위의 라우팅·추출자·응답 변환. HTTP 처리 자체는 hyper가 한다.
- **tower / tower-http**: 미들웨어 추상화(`Service`, `Layer`)와 HTTP용 기성 미들웨어. Axum은 자체 미들웨어 시스템 없이 tower를 그대로 쓴다.
- **sqlx**: async SQL 클라이언트. ORM이 아니라 `JdbcTemplate`에 가깝다.

lib.rs와 main.rs를 나눈 것은 통합 테스트가 라이브러리 크레이트만 가져다 쓸 수 있기 때문이다.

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
    let state = AppState {
        db,
        api_key: api_key.into(),
    };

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

`SpringApplication.run()`이 하는 일(설정 읽기, 빈 생성, 내장 톰캣 기동)을 `main`에서 손으로 한다. 기동 순서가 코드 순서 그대로다.

- 설정은 환경 변수로 받았다. 파일과 환경별 계층은 [관측성과 배포](/2026/12/14/rust-observability-deployment/#3-설정-파일-환경-환경-변수의-계층)에서 다룬다.
- `axum::serve`는 리스너와 `Router`를 받아 HTTP 서버를 돌린다.
- `with_graceful_shutdown`에 넘긴 future가 끝나면(여기서는 Ctrl+C) 새 연결을 받지 않고, 처리 중인 요청이 끝나기를 기다린 뒤 반환한다. 컨테이너가 보내는 SIGTERM까지 받는 버전은 [관측성과 배포](/2026/12/14/rust-observability-deployment/#9-main과-graceful-shutdown)에 있다.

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
```

같은 파일의 나머지는 라우터를 조립하는 `app` 함수다.

```rust
// src/lib.rs (이어서)
pub fn app(state: AppState) -> Router {
    // 쓰기 라우트에만 인증 미들웨어를 건다
    let writes = Router::new()
        .route("/users", post(users::create_user))
        .route("/users/{id}", axum::routing::delete(users::delete_user))
        .route_layer(from_fn_with_state(
            state.clone(),
            middleware::require_api_key,
        ));

    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/users", get(users::list_users))
        .route("/users/{id}", get(users::get_user))
        .merge(writes)
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            Duration::from_secs(5),
        ))
        .layer(from_fn(middleware::access_log))
        .with_state(state)
}
```

**라우팅.** `route(경로, 메서드 라우터)`로 등록하고, 같은 경로에 `get(a).post(b)`처럼 메서드를 이어 붙일 수 있다. 경로 파라미터는 Axum 0.8부터 `{id}` 문법이다(0.7까지는 `:id`). 라우트 표가 한 함수에 모여 있어서 어노테이션 스캔 없이 코드만 읽으면 된다.

**`merge`와 `route_layer`.** 쓰기 라우트만 모은 라우터에 인증 미들웨어를 걸고 전체 라우터에 합쳤다. 같은 /users에 공개 GET과 인증 POST가 섞여 있어도 합칠 때 메서드별로 병합된다. Spring Security의 메서드별 `requestMatchers` 설정을 라우터 구조로 표현한 셈이다.

**`with_state`.** 라우터 전체에 상태를 주입하고, 핸들러는 `State<AppState>` 인자로 꺼내 쓴다(5절). 상태 타입이 맞지 않는 핸들러를 등록하면 컴파일 에러다. Spring에서 빈이 없을 때 기동 중에 예외가 나는 것과 달리 빌드 단계에서 걸린다.

**상태는 싸게 복제되어야 한다.** Axum은 요청마다 상태를 복제해 핸들러에 넘긴다. SQLx의 커넥션 풀은 내부가 `Arc`라 복제해도 풀은 하나이고 참조 카운트만 오른다. API 키를 String이 아니라 `Arc<str>`로 둔 것도 요청마다 문자열을 복사하지 않기 위해서다. 상태 구조체가 곧 Spring 컨테이너의 "싱글턴 빈 모음"이다.

**인메모리 SQLite 주의점.** `sqlite::memory:`는 커넥션마다 별도의 빈 DB가 생기므로 커넥션을 하나로 고정하고, 커넥션이 닫혀 DB가 사라지지 않도록 유휴 시간·최대 수명을 껐다. PostgreSQL에서는 `max_connections`를 HikariCP의 `maximumPoolSize`처럼 정하고, 자리표시자가 `?` 대신 `$1`이 된다.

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
```

생성 핸들러는 검증, INSERT, 유일 제약 위반 변환을 차례로 한다.

```rust
// src/users.rs (이어서)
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
```

조회·목록·삭제 핸들러는 같은 모양이라 함께 본다.

```rust
// src/users.rs (이어서)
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
    let users =
        sqlx::query_as::<_, User>("SELECT id, email, name FROM users ORDER BY id LIMIT ? OFFSET ?")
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

Spring MVC는 어노테이션을 보고 런타임에 인자 리졸버가 값을 채운다. Axum은 **인자 타입 자체**가 추출 방법이다. `Path<i64>`는 경로 파라미터를 i64로, `Query<ListParams>`는 쿼리 문자열을 serde로 구조체에, `State<AppState>`는 라우터 상태를 꺼낸다는 뜻이다. `Path(id)`처럼 인자 자리에서 바로 구조 분해할 수 있다.

추출자는 `FromRequestParts`(헤더·경로·쿼리)나 `FromRequest`(본문 소비)를 구현한 타입이다. 본문은 스트림이라 한 번만 읽을 수 있으므로 **본문을 소비하는 추출자는 마지막 인자 하나만** 가능하다. 순서를 바꾸면 메시지가 장황한 컴파일 에러가 나는데, 핸들러에 `#[axum::debug_handler]`를 붙이면 원인을 짚어 준다(macros feature).

추출에 실패하면 핸들러는 호출되지 않고 추출자의 **거절(rejection)** 응답이 바로 나간다. 실제 응답은 9절에서 본다.

### 5.2 반환 타입도 트레이트다

핸들러는 `IntoResponse`를 구현한 무엇이든 반환할 수 있다. 문자열(/health), 상태 코드(delete_user의 204), 상태 코드와 본문의 튜플(create_user의 201), 그리고 둘 다 응답이 될 수 있는 `Result`다. Spring의 `ResponseEntity`와 비교하면 이렇다.

```rust
// Spring: ResponseEntity.status(201).body(user)
Ok((StatusCode::CREATED, AppJson(user)))
```

`Result`를 반환하니 핸들러 안에서 `?`를 쓴다. DB 에러는 `?`가 `#[from]` 변환으로 AppError의 Db 변형으로 바꾸고, `ok_or(AppError::NotFound(id))?`는 None을 404용 에러로 바꾼다. Spring에서 서비스가 예외를 던지고 `@ControllerAdvice`가 잡던 흐름이, 반환 타입을 따라 흐르는 값이 됐다.

---

## 6. SQLx로 DB 다루기

핸들러 안의 SQL을 따로 보자.

- **`query_as::<_, User>(sql)`**: 결과 행을 User로 매핑한다. `#[derive(sqlx::FromRow)]`가 컬럼과 필드 이름을 맞추는 RowMapper 역할을 한다. 컬럼이 없거나 타입이 안 맞으면 실행 시점에 에러가 난다.
- **`.bind(value)`**: `?` 자리에 순서대로 값을 바인딩한다. 문자열을 이어 붙여 SQL을 만들지 않으므로 SQL 인젝션이 없다. PreparedStatement의 set 메서드와 같다.
- **fetch 계열**: `fetch_one`(정확히 한 행), `fetch_optional`(0~1행, Option), `fetch_all`(여러 행), `execute`(영향받은 행 수). 없을 수 있는 조회는 fetch_optional로 받아 None을 404로 바꾼다.
- **`RETURNING`**: INSERT한 행을 바로 돌려받는다. SQLite 3.35+와 PostgreSQL이 지원한다. JPA의 `save()`가 ID를 채워 주던 일을 SQL 한 줄로 한다.
- **유일 제약 위반**: 데이터베이스 에러의 `is_unique_violation()`으로 드라이버에 상관없이 판별해 409로 바꿨다. Spring에서 DataIntegrityViolationException을 잡아 분기하던 일이다.

이 글은 런타임에 SQL을 넘기는 `query_as` 함수를 썼다. SQLx의 대표 기능인 **`query!`/`query_as!` 매크로**는 컴파일할 때 실제 DB(또는 `cargo sqlx prepare`로 저장한 메타데이터)로 SQL과 컬럼 타입을 검사하고 결과 타입까지 만든다. 대신 빌드 환경에 DB 접속 정보나 `.sqlx` 디렉터리가 필요하다. 이 글의 예제는 DB 없이 빌드되도록 함수 버전을 썼고 매크로 버전은 실행해 보지 않았다.

트랜잭션은 이런 모양이다(이 부분은 이 글에서 실행하지 않았다).

```rust
let mut tx = state.db.begin().await?;
sqlx::query("...").execute(&mut *tx).await?;
tx.commit().await?; // commit 없이 tx가 drop되면 롤백
```

`@Transactional`의 "예외가 나면 롤백"이, `?`로 일찍 반환하면 tx가 drop되며 롤백되는 RAII로 바뀐 것이다.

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
```

이 enum을 HTTP 응답으로 바꾸는 규칙이 `IntoResponse` 구현이다.

```rust
// src/error.rs (이어서)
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
```

마지막으로, JSON 추출 실패도 같은 형식으로 내보내는 추출자다.

```rust
// src/error.rs (이어서)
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

- **도메인 에러 → 상태 코드 매핑이 `match` 하나에 모여 있다.** `@ExceptionHandler` 메서드 여러 개를 하나의 match로 바꾼 것이고, enum에 변형을 추가하고 매핑을 빠뜨리면 컴파일 에러(E0004)가 난다. Spring에서는 핸들러를 빠뜨려도 컴파일은 되고 실행 중에 스택 트레이스 로그와 함께 500이 나간다.
- **DB 에러는 내용을 숨긴다.** `sqlx::Error`의 메시지에는 SQL이나 스키마 정보가 들어 있을 수 있으므로 응답에는 일반 문구만 내고 원인은 로그로 남긴다. 실무에서는 `eprintln!` 대신 `tracing::error!`를 쓴다.
- **AppJson은 거절을 우리 형식으로 바꾸는 추출자다.** 기본 Json 추출자의 거절 응답은 평문이다. `#[from_request(via(Json), rejection(AppError))]`는 "Json으로 추출하되, 실패하면 그 거절을 AppError로 변환하라"는 뜻이고, BadJson 변형의 `#[from]`이 그 변환을 제공한다. 상태 코드는 Axum이 정한 것(400/415/422)을 그대로 쓴다. Spring에서 본문 변환 예외를 `@ControllerAdvice`로 잡던 일이다.

이 글에서는 Json만 감쌌기 때문에 Path와 Query의 거절은 여전히 기본 평문 응답이다(9절의 /users/abc). 모든 에러를 JSON으로 통일하려면 같은 방식으로 AppPath, AppQuery를 만든다.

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

    println!(
        "{method} {path} -> {} ({}us)",
        res.status().as_u16(),
        start.elapsed().as_micros()
    );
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

**`from_fn` 미들웨어**는 요청과 `Next`를 받아 응답을 돌려주는 async 함수다. `next.run(req).await` 앞은 요청 전처리, 뒤는 응답 후처리다. 서블릿 필터에서 `chain.doFilter()` 앞뒤에 코드를 쓰던 것과 같은 구조이고, `next.run`을 부르지 않고 응답을 반환하면 체인이 끊긴다(require_api_key의 401). `from_fn_with_state`로 만들면 미들웨어도 상태를 추출자로 꺼낼 수 있다.

예제의 API 키 비교(`==`)는 상수 시간 비교가 아니라 타이밍 공격에 이론상 노출된다. 운영에서는 `subtle` 크레이트 같은 상수 시간 비교를 쓴다.

**`layer`와 `route_layer`.** layer는 매칭되는 라우트가 없을 때의 404까지 포함한 라우터 전체를 감싸고, route_layer는 **매칭된 라우트에만** 적용된다. 인증을 route_layer로 건 이유다. layer로 걸었다면 존재하지 않는 경로에도 401이 났을 것이다. 다만 경로는 맞고 메서드가 틀린 경우(PUT /users/2)는 매칭으로 취급되어 인증이 먼저 돈다. 9절의 마지막 요청이 405가 아니라 401을 받은 이유다. Spring Security라면 POST에만 인증을 걸었을 때 이 요청은 인증을 거치지 않고 405가 되고, `anyRequest().authenticated()`로 나머지 전체에 인증을 걸었을 때만 401이 된다.

**순서.** 나중에 추가한 레이어가 바깥쪽이다. `.layer(a).layer(b)`라면 b가 a를 감싸서, 요청은 b → a → 핸들러 순으로, 응답은 그 반대로 지난다. 위 코드는 TimeoutLayer 다음에 access_log를 추가했으므로 access_log가 가장 바깥이고, 타임아웃으로 생긴 408 응답도 로그에 찍힌다. 반대로 access_log를 안쪽에 두면 타임아웃이 그 future까지 통째로 drop하므로 `next.run` 뒤의 로그 줄이 실행되지 않아, 타임아웃된 요청은 로그에 남지 않는다. Spring에서 `@Order`로 정하던 필터 순서가 등록 순서로 정해진다.

**tower-http의 기성 레이어.** TimeoutLayer는 핸들러가 정해진 시간 안에 끝나지 않으면 그 future를 drop하고([취소는 drop이다](/2026/12/07/rust-async-tokio/#7-join과-select-취소는-drop이다)) 408을 돌려준다. 같은 크레이트에 CORS, 압축, 요청 로그 레이어 등이 있고, tower 위에 있으므로 tonic(gRPC) 서버에도 그대로 쓴다.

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

이메일은 소문자로 정규화되어 저장됐다. 실패 경로는 응답 본문과 상태 코드만 옮긴다.

```text
# 같은 이메일 다시 → 유일 제약 위반 → 409
{"error":"email already exists: kim@example.com"} [409]

# x-api-key 없이 POST → 미들웨어에서 401, 핸들러는 실행되지 않음
{"error":"missing or invalid api key"} [401]

# name 필드 누락 → JsonRejection → 422
{"error":"Failed to deserialize the JSON body into the target type: missing field `name` at line 1 column 28"} [422]

# 깨진 JSON ('{"email":"park@example.com",') → 400
{"error":"Failed to parse the request body as JSON: EOF while parsing a value at line 1 column 28"} [400]

# content-type이 JSON이 아님 (-H 없이 -d만 주면 curl 기본값 application/x-www-form-urlencoded) → 415
{"error":"Expected request with `Content-Type: application/json`"} [415]

# 형식은 맞지만 도메인 검증 실패 ('{"email":"park","name":"park"}') → 400
{"error":"invalid email: park"} [400]
```

JSON 관련 실패는 400/415/422로 갈렸고 모두 `{"error": ...}` 형식이다. 조회와 삭제는 이랬다.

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

# 서버 쪽 access_log (앞부분과 끝부분)
listening on 127.0.0.1:3000
GET /health -> 200 (27us)
POST /users -> 201 (227us)
(중략)
PUT /users/2 -> 401 (14us)
shutdown signal received
```

`Query`와 `Path`의 거절은 감싸지 않았으므로 평문이다(7절). 서버 로그는 요청마다 한 줄씩 찍혔고(처리 시간은 실행마다 다르다), 마지막 줄은 SIGINT를 보낸 뒤 graceful shutdown 블록이 찍은 것이다.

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
    app(AppState {
        db,
        api_key: "test-key".into(),
    })
}

async fn send(app: &Router, req: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(req).await.unwrap(); // 소켓 없이 Router를 서비스로 직접 호출
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let body = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, body)
}

fn post_user(body: Value, key: Option<&str>) -> Request<Body> {
    let mut b = Request::post("/users").header("content-type", "application/json");
    if let Some(k) = key {
        b = b.header("x-api-key", k);
    }
    b.body(Body::from(body.to_string())).unwrap()
}
```

도우미 세 개로 테스트 본문은 짧아진다. 먼저 생성 후 조회다.

```rust
// tests/api.rs (이어서)
#[tokio::test]
async fn create_then_get() {
    let app = test_app().await;
    let (status, created) = send(
        &app,
        post_user(
            json!({"email": "Kim@Example.com", "name": "kim"}),
            Some("test-key"),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(created["email"], "kim@example.com");

    let id = created["id"].as_i64().unwrap();
    let (status, fetched) = send(
        &app,
        Request::get(format!("/users/{id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fetched, created);
}
```

중복 이메일과 필드 누락처럼 실패 경로도 같은 방식으로 확인한다.

```rust
// tests/api.rs (이어서)
#[tokio::test]
async fn duplicate_email_is_409() {
    let app = test_app().await;
    let body = json!({"email": "lee@example.com", "name": "lee"});
    send(&app, post_user(body.clone(), Some("test-key"))).await;
    let (status, err) = send(&app, post_user(body, Some("test-key"))).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        err,
        json!({"error": "email already exists: lee@example.com"})
    );
}

#[tokio::test]
async fn missing_field_is_422_json() {
    let app = test_app().await;
    let (status, err) = send(&app, post_user(json!({"email": "a@b.c"}), Some("test-key"))).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(
        err["error"]
            .as_str()
            .unwrap()
            .contains("missing field `name`")
    );
}
```

타임아웃 테스트는 Tokio의 가상 시간을 쓴다.

```rust
// tests/api.rs (이어서)
#[tokio::test(start_paused = true)] // 가상 시간: sleep이 실제로 기다리지 않고 시계를 앞으로 돌린다
async fn slow_handler_times_out_408() {
    use axum::routing::get;
    use std::time::Duration;
    use tower_http::timeout::TimeoutLayer;

    let app = Router::new()
        .route(
            "/slow",
            get(|| async {
                tokio::time::sleep(Duration::from_secs(10)).await;
                "done"
            }),
        )
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            Duration::from_secs(5),
        ));
    let res = app
        .oneshot(Request::get("/slow").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::REQUEST_TIMEOUT);
}
```

```text
$ cargo test --test api
(중략)
running 4 tests
test slow_handler_times_out_408 ... ok
test missing_field_is_422_json ... ok
test duplicate_email_is_409 ... ok
test create_then_get ... ok

test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s
```

- **테스트마다 새 인메모리 DB.** `test_app()`이 매번 새 DB에 마이그레이션을 돌리므로, 병렬로 실행되는 테스트끼리 데이터가 섞이지 않는다. `@Transactional` 롤백이나 `@DirtiesContext` 없이 격리된다. `#[sqlx::test]` 속성도 같은 격리를 제공한다(이 글에서는 쓰지 않았다).
- **`app.clone().oneshot(req)`**: `oneshot`은 서비스를 소비하므로 복제해서 쓴다. `Router` 복제는 내부가 `Arc`라 싸다.
- **본문 읽기**: 응답 본문은 스트림이라 `http_body_util::BodyExt::collect`로 모아서 바이트로 바꾼다.
- **`start_paused = true`**: Tokio의 가상 시간이다. 모든 태스크가 타이머를 기다리면 런타임이 시계를 바로 다음 타이머로 돌리므로, "10초 걸리는 핸들러에 5초 타임아웃" 테스트가 실제로 기다리지 않는다. `test-util` feature가 필요하다. 테스트 도구 전반은 [테스트와 벤치마크](/2026/12/14/rust-testing-benchmarks/)에서 다룬다.

---

## 11. Spring Boot와 가장 다른 점: 블로킹 호출

핸들러는 Tokio 워커 스레드에서 돈다. 동기 드라이버나 무거운 계산을 그대로 부르면 다른 요청까지 멈추므로, async 드라이버를 쓰고 동기 작업은 [`spawn_blocking`](/2026/12/07/rust-async-tokio/#10-블로킹-작업-spawn_blocking)으로 보낸다. Spring Boot 3.2+의 가상 스레드는 블로킹 호출이 캐리어 스레드를 놓아주지만, Tokio에는 그런 장치가 없다.

---

## 정리

- Axum 앱은 `Router` 하나다. `route`로 등록하고(0.8부터 `{id}` 문법), `merge`로 합치며, `with_state`로 싸게 복제되는 상태를 주입한다.
- 추출자는 인자 타입이고, 본문을 소비하는 추출자는 마지막 인자 하나만 가능하다. 실패하면 핸들러 대신 거절 응답이 나간다.
- SQLx는 `query_as` + `FromRow`로 결과를 매핑하고, `migrate!()`가 Flyway 역할을 한다.
- 에러는 `thiserror` enum의 `IntoResponse` 구현 하나로 상태 코드와 JSON 본문을 정하고, 추출 실패도 같은 형식으로 바꾼다.
- 미들웨어는 tower 레이어다. 나중에 추가한 레이어가 바깥이고, `route_layer`는 매칭된 라우트에만 적용된다.
- `Router`는 `Service`이므로 `oneshot`으로 소켓 없이 통합 테스트한다.

처음부터 읽으려면 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/)에서 시작하면 되고, 나머지 글은 [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/), [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/), [이터레이터와 클로저](/2026/12/07/rust-iterators-closures/), [async/await와 Tokio](/2026/12/07/rust-async-tokio/), [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/), [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/), [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/)다. 이어서 [모듈과 Cargo](/2026/12/14/rust-modules-cargo/), [테스트와 벤치마크](/2026/12/14/rust-testing-benchmarks/), [관측성과 배포](/2026/12/14/rust-observability-deployment/)에서 프로젝트 구성부터 운영까지 다룬다.

## 참고 자료

- [axum 0.8.9 문서](https://docs.rs/axum/0.8.9/axum/) (특히 `extract`, `middleware`, `error_handling` 모듈)
- [axum 저장소의 examples 디렉터리](https://github.com/tokio-rs/axum/tree/main/examples)
- [SQLx 문서](https://docs.rs/sqlx), [SQLx README](https://github.com/launchbadge/sqlx)
- [tower 문서](https://docs.rs/tower), [tower-http 문서](https://docs.rs/tower-http)
- [Tokio 문서: `tokio::test`의 `start_paused`](https://docs.rs/tokio/1.54.1/tokio/attr.test.html)
- [Spring Framework 문서: Web MVC](https://docs.spring.io/spring-framework/reference/web/webmvc.html)
