---
title: "Rust 운영: tracing, 메트릭, 설정, 그리고 컨테이너 배포"
subtitle: "tracing span과 구조화 로그, OpenTelemetry 연동, Prometheus 메트릭, panic 처리, 계층형 설정, release 프로필 최적화, distroless 멀티 스테이지 빌드를 Logback·MDC·Micrometer·Spring 프로필·JVM 이미지와 비교"
layout: post
date: "2026-12-14"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "rust, tracing, tracing-subscriber, structured logging, span, opentelemetry, metrics, prometheus, panic hook, catch panic, config, environment variables, docker, multi-stage build, distroless, release profile, lto, codegen-units, strip, logback, slf4j, mdc, micrometer, spring profiles"
description: "Java/Kotlin 백엔드 개발자를 위한 Rust 서비스 운영 정리. tracing의 이벤트와 span, #[instrument], tracing-subscriber의 EnvFilter와 JSON 로그, 요청 ID 전파, tracing-opentelemetry 연동, metrics와 Prometheus exporter, panic 훅과 CatchPanicLayer, config 크레이트의 계층형 설정, SIGTERM graceful shutdown, LTO·codegen-units·strip로 줄인 바이너리, BuildKit 캐시와 distroless를 쓴 멀티 스테이지 Docker 빌드를 Logback·MDC·Micrometer·Spring 프로필·JVM 컨테이너 이미지와 비교하며 실제로 실행한 결과로 설명합니다."
series: "Rust 마스터"
series_order: 12
tags:
  - Rust
  - Observability
  - Docker
  - Spring
  - Java
categories:
  - rust
---

## 들어가며

Spring Boot 서비스를 운영에 올릴 때 필요한 것들은 대부분 스타터 하나로 따라온다. SLF4J와 Logback으로 로그를 남기고, MDC에 요청 ID를 넣고, Actuator와 Micrometer로 메트릭을 내보내고, `application-prod.yml`로 환경별 설정을 나누고, Jib이나 Buildpacks로 이미지를 만든다.

Rust에서는 같은 일을 크레이트 몇 개를 골라 조립한다. 수고가 드는 대신 무엇이 들어 있는지 모두 코드에 보이고, 결과물은 런타임 없이 실행되는 작은 바이너리 하나다.

이 글은 [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/)의 서버 구조를 DB 없이 줄인 주문 서비스에 운영 기능을 하나씩 붙인다. 로그와 span, 요청 ID, 메트릭, OpenTelemetry, panic 처리, 설정, 빌드 최적화, 컨테이너 이미지까지다. async 런타임과 `select!`는 [async/await와 Tokio](/2026/12/07/rust-async-tokio/), 워크스페이스와 Cargo.toml 구조는 [모듈과 Cargo](/2026/12/14/rust-modules-cargo/)에서 다뤘다.

**실행 환경:**

- rustc·cargo 1.98.1, edition 2024, aarch64-apple-darwin, Docker 28.5.1(Docker Desktop, linux/arm64 이미지)
- 크레이트 버전은 2절의 Cargo.toml 그대로다. axum 0.8.9, tokio 1.54.1, tracing 0.1.44, tracing-subscriber 0.3.23, tower-http 0.7.1, metrics 0.25.1, metrics-exporter-prometheus 0.19.0, config 0.15.27, opentelemetry·opentelemetry_sdk 0.33.1, tracing-opentelemetry 0.34.0
- 서버는 로컬에서 띄워 curl로 호출했고, 같은 코드를 Docker로 빌드해 컨테이너로도 실행했다. `cargo clippy -- -D warnings`를 통과했다.
- 로그의 시각, 요청 ID(UUID), 처리 시간, 빌드 시간은 실행마다 다르다. OTLP로 수집기에 보내는 구성은 실행하지 않았다(7절).

---

## 1. Spring Boot 운영 도구와의 대응

| 하는 일 | Spring Boot | Rust (이 글) |
|---|---|---|
| 로그 API | SLF4J | `tracing` 매크로 |
| 로그 출력 | Logback appender, encoder | `tracing-subscriber`의 layer |
| 요청 문맥 | MDC (ThreadLocal) | span (async 경계를 따라간다) |
| 로그 레벨 설정 | `logging.level.*` | `EnvFilter` (`RUST_LOG`) |
| 분산 추적 | Micrometer Tracing, OTel Java agent | `tracing-opentelemetry` |
| 메트릭 | Micrometer + Actuator | `metrics` + Prometheus exporter |
| 예외 → 500 | `@ControllerAdvice`, 기본 에러 처리 | panic 훅 + `CatchPanicLayer` |
| 환경별 설정 | 프로필, `application-{profile}.yml` | `config` 크레이트 계층 |
| 이미지 | Jib, Buildpacks, JRE 베이스 | 멀티 스테이지 Dockerfile, distroless |

---

## 2. 의존성

```toml
# Cargo.toml
[package]
name = "orders"
version = "0.1.0"
edition = "2024"

[dependencies]
axum = "=0.8.9"
tokio = { version = "=1.54.1", features = ["full"] }
serde = { version = "1", features = ["derive"] }
config = { version = "=0.15.27", default-features = false, features = ["toml"] }
tracing = "=0.1.44"
tracing-subscriber = { version = "=0.3.23", features = ["env-filter", "json"] }
tower-http = { version = "=0.7.1", features = ["trace", "request-id", "catch-panic"] }
metrics = "=0.25.1"
metrics-exporter-prometheus = { version = "=0.19.0", default-features = false }
opentelemetry = "=0.33.1"
opentelemetry_sdk = "=0.33.1"
opentelemetry-stdout = "=0.33.2"
tracing-opentelemetry = "=0.34.0"

[profile.release]
lto = "fat"         # 크레이트 경계를 넘는 최적화
codegen-units = 1   # 병렬 코드 생성을 포기하고 최적화 기회를 늘린다
strip = true        # 심볼까지 제거 (기본값은 debuginfo만 제거)
```

로그와 추적에 크레이트가 여럿 필요한 것은 SLF4J(API)와 Logback(구현)을 나눈 것과 같은 구조다. 라이브러리는 `tracing`(API)에만 의존하고, 출력 방식은 실행 파일이 subscriber로 정한다. Axum, Tokio, tower-http, SQLx도 내부에서 `tracing`으로 이벤트를 남기므로 subscriber 하나로 모두 모인다.

---

## 3. 설정: 파일, 환경, 환경 변수의 계층

Spring Boot는 `application.yml` 위에 `application-prod.yml`을 겹치고, 그 위에 환경 변수(`SERVER_PORT`)가 이긴다. `config` 크레이트로 같은 계층을 만든다.

```rust
// src/settings.rs
use config::{Config, ConfigError, Environment, File};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct Settings {
    pub service_name: String,
    pub server: Server,
    pub log: Log,
}

#[derive(Debug, Deserialize)]
pub struct Server {
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Deserialize)]
pub struct Log {
    pub filter: String, // RUST_LOG 문법: "info,orders=debug"
    pub json: bool,
    pub otel_stdout: bool,
}

impl Settings {
    /// 우선순위(뒤가 이긴다): default.toml < {APP_ENV}.toml < 환경 변수 APP__*
    pub fn load() -> Result<Self, ConfigError> {
        let env = std::env::var("APP_ENV").unwrap_or_else(|_| "local".into());
        Config::builder()
            .add_source(File::with_name("config/default"))
            .add_source(File::with_name(&format!("config/{env}")).required(false))
            .add_source(Environment::with_prefix("APP").separator("__"))
            .build()?
            .try_deserialize()
    }
}
```

기본 파일과 운영 파일이다. 운영 파일에는 바뀌는 값만 둔다.

```toml
# config/default.toml
service_name = "orders"

[server]
host = "127.0.0.1"
port = 3000

[log]
filter = "info,orders=debug"
json = false
otel_stdout = false
```

```toml
# config/prod.toml
[server]
host = "0.0.0.0"
port = 8080

[log]
filter = "info,tower_http=info"
json = true
```

`APP_ENV=prod APP__SERVER__PORT=9090`으로 실행하면, 기본값 위에 `prod.toml`이 겹치고 그 위에 환경 변수가 포트를 다시 덮는다. 시작 로그에 찍힌 최종 설정은 `host: "0.0.0.0", port: 9090`, `filter: "info,tower_http=info", json: true`였다. host와 json은 prod.toml에서, port는 환경 변수에서, 나머지는 기본 파일에서 왔다. 환경 변수 이름의 `__`는 중첩 구분자라서 `APP__SERVER__PORT`가 server.port가 된다. Spring의 relaxed binding과 같은 역할이다.

다른 점은 **결과가 타입이 있는 구조체**라는 것이다. 값의 타입이 틀리거나 필수 키가 빠지면 `try_deserialize`에서 실패하고 서버가 뜨지 않는다. `@ConfigurationProperties` + `@Validated`에서 필드 타입 자체가 검증인 셈이다. 비밀 값은 파일 대신 환경 변수나 시크릿 마운트로 주입하고, 시작 로그에 찍히지 않도록 `secrecy` 같은 크레이트로 감싼다.

---

## 4. tracing: 이벤트와 span

`tracing`의 기본 단위는 둘이다.

- **이벤트**: 한 시점의 기록. `info!(order_id = id, "order created")`처럼 메시지와 **구조화된 필드**를 함께 남긴다. SLF4J의 `log.info("order created: {}", id)`와 달리 필드가 문자열에 녹지 않고 키·값으로 남는다.
- **span**: 시작과 끝이 있는 구간. 그 안에서 남긴 이벤트는 span의 필드를 문맥으로 물려받는다. 요청 하나, 핸들러 하나, DB 쿼리 하나가 각각 span이 된다.

subscriber 조립은 `telemetry.rs`에 모았다.

```rust
// src/telemetry.rs
use opentelemetry::trace::TracerProvider as _;
use opentelemetry_sdk::{Resource, trace::SdkTracerProvider};
use tracing_subscriber::{EnvFilter, fmt, layer::SubscriberExt, util::SubscriberInitExt};

use crate::settings::Log;

/// 로그 구독자를 조립한다. 반환한 provider는 종료할 때 shutdown해서 남은 span을 내보낸다.
pub fn init(service: &str, log: &Log) -> Option<SdkTracerProvider> {
    let filter = EnvFilter::try_from_default_env() // RUST_LOG가 있으면 그것이 이긴다
        .unwrap_or_else(|_| EnvFilter::new(&log.filter));

    // OpenTelemetry: span을 OTel span으로 바꿔 내보낸다 (여기서는 stdout exporter)
    let provider = log.otel_stdout.then(|| {
        SdkTracerProvider::builder()
            .with_resource(Resource::builder().with_service_name(service.to_string()).build())
            .with_simple_exporter(opentelemetry_stdout::SpanExporter::default())
            .build()
    });
    let otel = provider
        .as_ref()
        .map(|p| tracing_opentelemetry::layer().with_tracer(p.tracer(service.to_string())));

    tracing_subscriber::registry()
        .with(filter)
        .with(log.json.then(|| fmt::layer().json().with_current_span(true)))
        .with((!log.json).then(fmt::layer))
        .with(otel)
        .init();

    // panic도 로그 파이프라인으로 보낸다. set_hook은 기본 훅을 대체하므로,
    // take_hook으로 꺼내 둔 기본 훅(stderr 출력, RUST_BACKTRACE 백트레이스)도 이어서 부른다
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        tracing::error!(panic = %info, "panic occurred");
        default_hook(info);
    }));
    provider
}
```

- `registry()` 위에 layer를 쌓는다. 필터, 출력 형식, OpenTelemetry가 각각 layer다. Logback에서 appender를 여러 개 붙이는 것과 비슷하다.
- `Option<Layer>`도 layer라서, 설정에 따라 JSON 출력과 사람이 읽는 출력 중 하나만 켜고, OTel layer는 켜거나 끌 수 있다.
- `EnvFilter`는 `RUST_LOG` 문법(`info,orders=debug`)으로 대상별 레벨을 정한다. Spring의 `logging.level.com.example=DEBUG`다. 환경 변수가 있으면 설정 파일보다 우선하게 했다.

핸들러에는 `#[instrument]`로 span을 붙인다.

```rust
// src/routes.rs
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use axum::{Json, extract::{Path, State}, http::StatusCode};
use serde::{Deserialize, Serialize};
use tracing::{info, instrument, warn};

#[derive(Clone, Default)]
pub struct AppState {
    next_id: Arc<AtomicU64>,
}

#[derive(Debug, Deserialize)]
pub struct NewOrder {
    item: String,
    qty: u32,
}

#[derive(Serialize)]
pub struct Created {
    id: u64,
}

// span 이름은 함수 이름. 인자는 기본으로 전부 기록되므로 skip하고 필요한 필드만 고른다
#[instrument(skip(state, body), fields(item = %body.item, qty = body.qty))]
pub async fn create_order(
    State(state): State<AppState>,
    Json(body): Json<NewOrder>,
) -> (StatusCode, Json<Created>) {
    let id = state.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    metrics::counter!("orders_created_total").increment(1);
    info!(order_id = id, "order created");
    (StatusCode::CREATED, Json(Created { id }))
}

#[instrument]
pub async fn get_order(Path(id): Path<u64>) -> StatusCode {
    warn!(order_id = id, "order not found");
    StatusCode::NOT_FOUND
}

pub async fn boom() -> &'static str {
    let orders: Vec<u64> = Vec::new();
    let _first = orders[0]; // 버그: 빈 Vec 인덱싱 -> panic
    "unreachable"
}
```

`#[instrument]`는 함수 호출 전체를 span으로 감싸는 속성 매크로다. 기본으로 모든 인자를 `Debug`로 기록하므로, 상태와 요청 본문은 `skip`하고 필요한 값만 `fields`로 골랐다. 개인정보가 로그에 새는 것을 막는 위치이기도 하다.

로컬 설정(사람이 읽는 형식)으로 실행해 요청 세 개를 보냈을 때의 로그다.

```text
2026-12-14T01:41:20.408445Z  INFO orders: starting settings=Settings { service_name: "orders", server: Server { host: "127.0.0.1", port: 3000 }, log: Log { filter: "info,orders=debug", json: false, otel_stdout: false } }
2026-12-14T01:41:20.609527Z  INFO orders: listening addr=127.0.0.1:3000
2026-12-14T01:41:20.633338Z  INFO http{method=POST uri=/orders request_id="req-123"}:create_order{item=keyboard qty=2}: orders::routes: order created order_id=1
2026-12-14T01:41:20.638800Z  WARN http{method=GET uri=/orders/7 request_id="1386e130-39aa-4f0a-80ae-66d68d4e4be6"}:get_order{id=7}: orders::routes: order not found order_id=7
```

`order created` 이벤트 앞에 `http{...}:create_order{...}`가 붙었다. 바깥 HTTP span(5절)과 핸들러 span의 필드가 모두 문맥으로 따라온 것이다.

### 4.1 JSON 로그와 MDC

운영 설정(`json = true`)에서는 같은 이벤트가 한 줄 JSON이 된다.

```text
{"timestamp":"2026-12-14T01:36:17.015756Z","level":"INFO","fields":{"message":"order created","order_id":1},"target":"orders::routes","span":{"item":"keyboard","qty":2,"name":"create_order"},"spans":[{"method":"POST","request_id":"req-123","uri":"/orders","name":"http"},{"item":"keyboard","qty":2,"name":"create_order"}]}
```

`spans` 배열에 바깥 span부터 차례로 필드가 들어 있다. 로그 수집기(Loki, Elasticsearch, CloudWatch)에서 `request_id`로 한 요청의 로그를 모두 모을 수 있다. Logback의 `LogstashEncoder`와 MDC로 만들던 결과다.

중요한 차이는 문맥이 **어디에 저장되는가**다. MDC는 `ThreadLocal`이라 요청 처리가 다른 스레드로 넘어가면(WebFlux, 코루틴, `@Async`) 직접 복사해 줘야 한다. `tracing`의 span은 future에 붙어서 `.await`를 넘어 다른 워커 스레드에서 이어 실행돼도 따라간다([async/await와 Tokio](/2026/12/07/rust-async-tokio/#4-런타임-rust에는-내장-executor가-없다)에서 본 work stealing 상황). `#[instrument]`가 async 함수에서 이 연결을 맡는다.

### 4.2 RUST_LOG로 레벨 바꾸기

재배포 없이 대상별 레벨을 바꿀 때는 `RUST_LOG`를 쓴다. `RUST_LOG=orders=info,tower_http=debug`로 실행하면 tower-http의 요청 시작·종료 이벤트가 보인다.

```text
DEBUG http{method=POST uri=/orders request_id="req-123"}: tower_http::trace::on_request: started processing request
 INFO http{method=POST uri=/orders request_id="req-123"}:create_order{item=keyboard qty=2}: orders::routes: order created order_id=1
DEBUG http{method=POST uri=/orders request_id="req-123"}: tower_http::trace::on_response: finished processing request latency=0 ms status=201
DEBUG http{method=POST uri=/orders request_id="req-123"}: tower_http::trace::on_eos: end of stream stream_duration=0 ms
```

(앞의 시각은 생략했다.) 레벨이 꺼진 이벤트는 필드 값을 계산하기 전에 걸러지므로 비용이 거의 없다. SLF4J에서 `if (log.isDebugEnabled())`로 감싸던 것을 매크로가 대신한다.

---

## 5. 요청 ID와 HTTP span: 레이어 조립

```rust
// src/app.rs
use axum::{Router, http::Request, middleware::from_fn, routing::{get, post}};
use metrics_exporter_prometheus::PrometheusHandle;
use tower_http::{
    catch_panic::CatchPanicLayer,
    request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer},
    trace::TraceLayer,
};

use crate::{metrics, routes};

pub fn build(prom: PrometheusHandle) -> Router {
    let api = Router::new()
        .route("/orders", post(routes::create_order))
        .route("/orders/{id}", get(routes::get_order))
        .route("/boom", get(routes::boom))
        .with_state(routes::AppState::default());

    // 나중에(아래에) 추가한 레이어가 바깥이다.
    // (바깥) track → request id 부여 → span → id 응답 헤더 → panic 포착 → 핸들러 (안쪽)
    api.route("/metrics", get(move || async move { prom.render() }))
        .layer(CatchPanicLayer::new())
        .layer(PropagateRequestIdLayer::x_request_id())
        .layer(TraceLayer::new_for_http().make_span_with(|req: &Request<_>| {
            let request_id = req
                .headers()
                .get("x-request-id")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("-");
            tracing::info_span!("http", method = %req.method(), uri = %req.uri(), request_id)
        }))
        .layer(SetRequestIdLayer::x_request_id(MakeRequestUuid))
        .layer(from_fn(metrics::track))
}
```

- `SetRequestIdLayer`는 `x-request-id` 헤더가 없으면 UUID를 만들어 넣는다. 게이트웨이가 이미 붙여 보냈다면 그 값을 그대로 쓴다.
- `TraceLayer`의 `make_span_with`에서 요청마다 `http` span을 만들고 요청 ID를 필드로 넣었다. 4절 로그의 `http{... request_id=...}`가 이것이다. Spring에서 서블릿 필터로 MDC에 넣던 일이다.
- `PropagateRequestIdLayer`는 같은 ID를 응답 헤더로 돌려준다. 클라이언트가 장애 문의를 할 때 이 값을 주면 로그를 바로 찾을 수 있다.

[Axum 글](/2026/12/10/rust-axum-rest-api/#8-미들웨어-tower-layer)에서 본 대로 나중에 추가한 레이어가 바깥이다. 그래서 요청 ID 부여는 span 생성보다 바깥(먼저)에 있어야 하고, 코드에서는 아래쪽에 적었다.

```text
$ curl -s -i -X POST http://127.0.0.1:3000/orders -H 'content-type: application/json' -H 'x-request-id: req-123' -d '{"item":"keyboard","qty":2}'
HTTP/1.1 201 Created
content-type: application/json
x-request-id: req-123
content-length: 8
date: Mon, 14 Dec 2026 01:36:04 GMT

{"id":1}
```

클라이언트가 보낸 `req-123`이 로그와 응답 헤더에 그대로 남았다. 헤더 없이 보낸 다른 요청은 UUID가 붙었다.

---

## 6. 메트릭: metrics와 Prometheus

`metrics` 크레이트는 Micrometer처럼 **파사드**다. 코드는 `counter!`, `gauge!`, `histogram!` 매크로로 기록만 하고, 어디로 내보낼지는 시작할 때 설치하는 recorder가 정한다.

```rust
// src/metrics.rs
use std::time::Instant;

use axum::{extract::Request, middleware::Next, response::Response};
use metrics_exporter_prometheus::{Matcher, PrometheusBuilder, PrometheusHandle};

/// 전역 recorder를 설치하고, /metrics에서 렌더링할 핸들을 돌려준다
pub fn install() -> PrometheusHandle {
    let buckets = [0.001, 0.005, 0.025, 0.1, 0.5, 1.0];
    PrometheusBuilder::new()
        // 버킷을 정하면 summary 대신 Prometheus histogram으로 내보낸다
        .set_buckets_for_metric(Matcher::Full("http_request_duration_seconds".into()), &buckets)
        .expect("버킷은 비어 있지 않다")
        .install_recorder()
        .expect("recorder는 한 번만 설치한다")
}

/// 요청 수와 처리 시간을 기록하는 미들웨어
pub async fn track(req: Request, next: Next) -> Response {
    let method = req.method().to_string();
    let start = Instant::now();
    let res = next.run(req).await;

    let status = res.status().as_u16().to_string();
    metrics::counter!("http_requests_total", "method" => method.clone(), "status" => status)
        .increment(1);
    metrics::histogram!("http_request_duration_seconds", "method" => method)
        .record(start.elapsed().as_secs_f64());
    res
}
```

5절의 레이어 맨 바깥에 이 미들웨어를 두었으므로 panic으로 생긴 500도 집계된다. 핸들러 안에서는 업무 지표(`orders_created_total`)를 직접 올렸다. 요청 넷을 보낸 뒤의 `/metrics` 응답이다.

```text
# TYPE orders_created_total counter
orders_created_total 1

# TYPE http_requests_total counter
http_requests_total{method="GET",status="500"} 1
http_requests_total{method="POST",status="201"} 1
http_requests_total{method="GET",status="404"} 1
http_requests_total{method="GET",status="200"} 1

# TYPE http_request_duration_seconds histogram
http_request_duration_seconds_bucket{method="GET",le="0.001"} 3
(중략)
http_request_duration_seconds_bucket{method="GET",le="+Inf"} 3
http_request_duration_seconds_sum{method="GET"} 0.000591542
http_request_duration_seconds_count{method="GET"} 3
(중략)
```

`GET 200` 한 건은 실행 스크립트가 서버가 떴는지 확인하려고 `/metrics`를 부른 것이다. 버킷을 지정하지 않았을 때는 같은 지표가 quantile을 미리 계산한 summary로 나왔다. summary는 인스턴스 여러 대의 값을 합칠 수 없으므로, Prometheus에서 백분위를 집계하려면 버킷을 정해 histogram으로 내보낸다. Micrometer에서 `publishPercentileHistogram()`을 켜던 것과 같은 선택이다.

Spring Actuator가 자동으로 내보내는 JVM·GC·커넥션 풀 지표 같은 것은 Rust에 기본으로 없고, 필요한 것을 골라 등록한다.

---

## 7. OpenTelemetry: span을 분산 추적으로

`telemetry.rs`의 OTel layer는 `tracing` span을 OpenTelemetry span으로 바꿔 exporter로 보낸다. 이 글에서는 결과를 눈으로 보기 위해 stdout exporter를 썼다. `APP__LOG__OTEL_STDOUT=true`로 실행하고 주문을 하나 만들었을 때 나온 span 하나다(일부 속성은 생략했다).

```text
Spans
Resource
	 ->  telemetry.sdk.version=String(Static("0.33.1"))
	 ->  service.name=String(Owned("orders"))
(중략)
	Name         : create_order
	TraceId      : c6cc41c0f9657639e7004f72b2f614c1
	SpanId       : 4c0b047c41709446
	TraceFlags   : TraceFlags(1)
	ParentSpanId : 4c1e2f3a868f5f93
	Kind         : Internal
(중략)
	Attributes:
		 ->  code.file.path: String(Static("src/routes.rs"))
(중략)
		 ->  item: String(Owned("keyboard"))
		 ->  qty: String(Owned("2"))
		 ->  busy_ns: I64(38625)
		 ->  idle_ns: I64(6333)
	Events:
	Event #0
	Name      : order created
```

- `#[instrument]`로 만든 create_order span이 ParentSpanId로 바깥 http span에 연결되어 같은 TraceId를 쓴다. span 안의 `info!` 이벤트는 OTel span 이벤트가 됐다.
- `busy_ns`와 `idle_ns`는 span이 실제로 일한 시간과 `.await`로 기다린 시간이다. async 코드에서 "어디서 기다렸나"를 보여 준다.
- 처음에는 Resource를 설정하지 않아 `service.name`이 `unknown_service:orders`로 나왔다. 추적 백엔드에서 서비스를 구분하는 값이므로 반드시 넣는다.

운영에서는 `opentelemetry-otlp` exporter로 OpenTelemetry Collector에 보내고, 수집기가 Jaeger·Tempo·Datadog 같은 백엔드로 넘긴다. 이 글에서는 그 구성은 실행하지 않았다. 서비스 간 추적을 이으려면 들어오는 요청의 `traceparent` 헤더에서 문맥을 꺼내 HTTP span의 부모로 삼는 처리도 필요하다.

Java에서는 OpenTelemetry Java agent가 바이트코드 계측으로 HTTP, JDBC 클라이언트를 자동 추적한다. Rust에는 런타임 계측이 없는 대신 Axum, SQLx, reqwest 같은 주요 크레이트가 `tracing` span을 직접 남겨, OTel layer 하나로 상당 부분이 연결된다.

---

## 8. panic 처리

Rust에서 panic은 버그를 뜻한다([에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/#4-panic-result-그리고-java-예외)). 그래도 운영 서버는 한 요청의 버그로 죽거나 아무 기록 없이 연결을 끊으면 안 된다. 이 예제는 두 단계로 처리했다.

1. **panic 훅**(`telemetry.rs`): 기본 훅은 stderr에 찍을 뿐이라 JSON 로그 파이프라인에 들어가지 않는다. 그래서 `tracing::error!`로도 보낸다. `set_hook`은 기본 훅을 **대체**하므로 그냥 바꾸면 stderr 출력과 `RUST_BACKTRACE` 백트레이스가 사라진다. `take_hook`으로 기본 훅을 꺼내 두었다가 새 훅 안에서 이어서 불렀다. 훅은 panic이 난 스레드에서 실행되므로 그때 활성인 span(요청 ID)이 함께 기록된다.
2. **`CatchPanicLayer`**(`app.rs`): 핸들러의 panic을 잡아 500 응답으로 바꾼다.

`/boom`을 호출한 결과다.

```text
$ curl -s -i http://127.0.0.1:3000/boom
HTTP/1.1 500 Internal Server Error
content-type: text/plain; charset=utf-8
x-request-id: 6b407dbf-aaec-4af6-9075-7d5efaeebb2a
content-length: 16
date: Mon, 14 Dec 2026 01:55:09 GMT

Service panicked

ERROR http{method=GET uri=/boom request_id="6b407dbf-aaec-4af6-9075-7d5efaeebb2a"}: orders::telemetry: panic occurred panic=panicked at src/routes.rs:44:24:
index out of bounds: the len is 0 but the index is 0

thread 'tokio-rt-worker' (936974) panicked at src/routes.rs:44:24:
index out of bounds: the len is 0 but the index is 0
note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
ERROR http{method=GET uri=/boom request_id="6b407dbf-aaec-4af6-9075-7d5efaeebb2a"}: tower_http::catch_panic: Service panicked: index out of bounds: the len is 0 but the index is 0
ERROR http{method=GET uri=/boom request_id="6b407dbf-aaec-4af6-9075-7d5efaeebb2a"}: tower_http::trace::on_failure: response failed classification=Status code: 500 Internal Server Error latency=0 ms
```

(같은 실행의 curl 응답과 서버 로그이고, 로그 앞의 시각은 생략했다.) `ERROR`로 시작하는 첫 줄은 새 훅이 남긴 구조화 로그이고, 빈 줄 다음의 `thread 'tokio-rt-worker' ... panicked` 세 줄은 이어서 부른 기본 훅의 stderr 출력이다. 응답 헤더와 로그의 요청 ID가 같고, 서버는 다음 요청을 계속 받았다. 6절의 `status="500"` 카운터도 이 요청이다.

`CatchPanicLayer`가 없어도 Tokio는 태스크의 panic을 그 태스크 안에 가두므로 서버 프로세스는 죽지 않는다. 다만 클라이언트는 응답 없이 연결이 끊긴다. 레이어를 빼고 실행해 보니 `/boom` 호출은 curl 종료 코드 52(서버가 빈 응답으로 연결을 닫음)로 끝났고, 바로 다음 주문 요청은 201로 정상 처리됐다. Spring에서 처리되지 않은 예외가 기본 에러 처리로 500이 되는 것과 같은 결과를 얻으려면 이 레이어가 필요하다.

한 가지 주의할 점이 있다. 바이너리를 줄이려고 release 프로필에 `panic = "abort"`를 켜면 panic이 스택을 되감지 않고 프로세스를 즉시 끝낸다. `CatchPanicLayer`가 잡을 기회가 없어 요청 하나의 버그가 서버 전체를 내리므로, 이 예제는 abort를 쓰지 않았다.

---

## 9. main과 graceful shutdown

```rust
// src/main.rs
mod app;
mod metrics;
mod routes;
mod settings;
mod telemetry;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let settings = settings::Settings::load()?;
    let otel = telemetry::init(&settings.service_name, &settings.log);
    tracing::info!(?settings, "starting");

    let prom = metrics::install();
    let addr = format!("{}:{}", settings.server.host, settings.server.port);
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    tracing::info!(%addr, "listening");

    axum::serve(listener, app::build(prom))
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    if let Some(provider) = otel {
        provider.shutdown()?; // 남은 span을 내보내고 끝낸다
    }
    Ok(())
}

/// Ctrl+C(SIGINT)와 컨테이너 종료 신호(SIGTERM) 중 먼저 오는 것을 기다린다
async fn shutdown_signal() {
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate()).expect("SIGTERM 핸들러 등록");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = term.recv() => {}
    }
    tracing::info!("shutdown signal received");
}
```

[Axum 글](/2026/12/10/rust-axum-rest-api/#3-main-설정-기동-graceful-shutdown)에서는 Ctrl+C만 기다렸다. 컨테이너 오케스트레이터는 종료할 때 **SIGTERM**을 보내므로, 그것도 함께 기다려야 한다. 컨테이너 안에서 이 바이너리는 PID 1로 실행되는데, 리눅스는 PID 1에 대해 핸들러를 등록하지 않은 시그널의 기본 동작(SIGTERM이면 종료)을 적용하지 않고 무시한다. 핸들러가 없으면 Docker(문서상 기본값 10초)나 Kubernetes(기본 30초)가 유예 시간 동안 기다리다 SIGKILL로 강제 종료하고, 처리 중이던 요청이 끊긴다. 11절에서 `docker stop`이 0.14초 만에 끝난 것이 이 처리 덕분이다. Spring Boot는 3.4부터 graceful shutdown이 기본값이고 JVM의 shutdown hook이 SIGTERM을 받아 처리하는데, Rust에서는 그 연결을 직접 쓴다.

종료 직전에 OTel provider를 `shutdown`해 아직 내보내지 않은 span을 보낸다. 배치 exporter를 쓰면 이 단계가 없을 때 마지막 몇 초의 추적이 사라진다.

---

## 10. release 프로필: 바이너리 크기와 빌드 시간

`cargo build --release`의 기본값도 충분히 최적화되어 있지만, 배포용 바이너리는 몇 가지를 더 조정할 수 있다. 같은 소스를 설정만 바꿔 빌드한 결과다(로컬, aarch64-apple-darwin, `cargo clean` 후 의존성 포함 전체 빌드 시간).

| 설정 | 바이너리 크기 | 빌드 시간 |
|---|---|---|
| debug | 19,837,496 B | - |
| release 기본값 | 4,399,792 B | 13.0초 |
| + `strip = true` | 3,227,344 B | 15.8초 |
| + `lto = "fat"`, `codegen-units = 1` | 2,524,496 B | 27.2초 |

- **`strip`**: release 기본값은 이미 디버그 정보를 지운다(`strip = "debuginfo"`). `true`는 심볼 테이블까지 지운다. 대신 panic 백트레이스에 함수 이름이 나오지 않으므로, 백트레이스가 필요하면 심볼을 따로 보관하거나 이 옵션을 끈다.
- **`lto = "fat"`**: 링크할 때 모든 크레이트를 한꺼번에 최적화해 크레이트 경계를 넘는 인라이닝과 죽은 코드 제거를 한다.
- **`codegen-units = 1`**: 코드 생성을 병렬로 나누지 않아 최적화 기회가 늘어난다. 빌드는 느려진다.

이 예제에서는 기본값 대비 크기가 약 43% 줄고 빌드 시간은 약 2배가 됐다. 런타임 성능 변화는 측정하지 않았다. 개발 중에는 기본 release 프로필을 쓰고, 배포 파이프라인에서만 무거운 설정을 쓰도록 별도 프로필(`[profile.dist]` 등)을 두는 방법도 있다.

JVM은 실행 중에 JIT가 최적화하지만, Rust는 빌드할 때 최적화를 끝내므로 시작 직후부터 최적화된 코드가 돌고 워밍업이 없다. GraalVM native-image가 JVM 쪽에서 같은 방향의 선택지다.

---

## 11. 컨테이너 이미지: 멀티 스테이지와 distroless

```dockerfile
# syntax=docker/dockerfile:1

# 1단계: 빌드. 툴체인과 소스, 의존성 캐시가 있는 큰 이미지
FROM rust:1.98-bookworm AS builder
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY src ./src
# 레지스트리와 target을 BuildKit 캐시로 두면 다시 빌드할 때 의존성을 재컴파일하지 않는다
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/app/target \
    cargo build --release --locked \
    && cp target/release/orders /orders

# 2단계: 실행. glibc와 CA 인증서만 있는 distroless 이미지
FROM gcr.io/distroless/cc-debian12:nonroot
WORKDIR /app
COPY --from=builder /orders /usr/local/bin/orders
COPY config ./config
ENV APP_ENV=prod
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/orders"]
```

- **1단계**는 Rust 툴체인이 든 공식 이미지에서 빌드한다. `--mount=type=cache`로 cargo 레지스트리와 `target/`을 BuildKit 캐시에 두어, 다시 빌드할 때 의존성을 재컴파일하지 않는다. `target/`이 캐시 마운트라 이미지 레이어에 남지 않으므로 바이너리를 밖으로 복사해 둔다.
- **2단계**는 distroless `cc` 이미지다. 셸도 패키지 관리자도 없고, glibc, libgcc_s, libssl, CA 인증서, tzdata 정도만 있다. 이미지를 풀어 확인했고, 빌드한 바이너리를 `ldd`로 보니 glibc 외에 libgcc_s를 링크한다. libgcc_s는 panic 때 스택을 되감는(unwinding) 데 쓰이므로, 8절의 `CatchPanicLayer`가 동작하려면 이 라이브러리가 있어야 한다. `nonroot` 태그라 root가 아닌 사용자로 실행된다.
- 프로젝트 루트의 `.dockerignore`에 `target`을 적어 로컬 빌드 산출물(수 GB가 되기도 한다)이 빌드 컨텍스트로 전송되지 않게 했다.
- `--locked`는 `Cargo.lock`과 다른 버전을 쓰지 않도록 한다. 로컬에서 테스트한 의존성 그대로 빌드된다.

빌드는 실제로 실행했다. 처음 빌드(의존성 내려받기와 전체 컴파일)는 25초가 걸렸고, 소스를 고친 뒤의 빌드는 캐시 덕분에 이 크레이트만 다시 컴파일해 13.7초가 걸렸다. 그 시간 대부분은 10절의 LTO 링크다.

```text
#13 0.156    Compiling orders v0.1.0 (/app)
#13 12.10     Finished `release` profile [optimized] target(s) in 11.99s
```

`docker images`가 보여 준 크기다.

| 이미지 | 크기 |
|---|---|
| rust:1.98-bookworm (빌드 단계) | 1.46GB |
| gcr.io/distroless/cc-debian12:nonroot (베이스) | 34.2MB |
| orders:0.1.0 (결과) | 36.9MB |
| 비교: eclipse-temurin:21-jre | 341MB |

빌드 단계의 1.46GB는 최종 이미지에 들어가지 않는다. JRE 베이스 이미지 하나가 341MB인 것과 비교하면 레지스트리 저장과 이미지 내려받기가 가벼워진다(JRE 크기는 같은 Docker에서 내려받아 확인했고, Spring Boot 애플리케이션 이미지는 만들어 보지 않았다).

컨테이너로 실행하고 종료했다.

```text
$ docker run -d --name orders-demo -p 8080:8080 orders:0.1.0
$ curl -s -X POST localhost:8080/orders -H 'content-type: application/json' -d '{"item":"monitor","qty":1}'
{"id":1}
$ docker stop orders-demo      # 0.14초, 종료 코드 0
$ docker logs orders-demo | tail -1
{"timestamp":"2026-12-14T01:55:33.195543Z","level":"INFO","fields":{"message":"shutdown signal received"},"target":"orders"}
```

`APP_ENV=prod`가 이미지에 들어 있으므로 JSON 로그와 8080 포트로 떴고, SIGTERM으로 정상 종료했다. 요청 세 개를 처리한 직후 `docker stats`의 메모리 사용량은 1.3MiB였다(이전 빌드에서는 1.5MiB). 부하 없는 측정이라 운영 수치는 아니지만, 힙과 JIT 코드 캐시를 미리 잡는 JVM과는 출발점이 다르다.

musl 타깃으로 정적 링크해 `scratch` 이미지에 바이너리만 넣는 방법(이 글에서는 실행하지 않았다)과, 의존성 컴파일 결과를 이미지 레이어로 캐시하는 `cargo-chef`도 널리 쓰인다.

---

## 정리

- `tracing`은 SLF4J 같은 API이고 subscriber의 layer가 Logback appender 역할을 한다. span은 MDC와 달리 future에 붙어 `.await`를 넘어 따라간다.
- `#[instrument]`로 함수를 span으로 감싸되 민감한 인자는 `skip`하고, 요청 ID는 tower-http 레이어로 부여·전파한다.
- `metrics`는 Micrometer 같은 파사드다. 버킷을 정해 histogram으로 내보낸다. OTel layer는 span의 부모·자식 관계를 그대로 보내며, `service.name`을 꼭 설정한다.
- panic은 기본 훅을 유지한 채 로그로도 보내고 `CatchPanicLayer`로 500을 돌려준다. `panic = "abort"`는 그 처리를 무력화한다.
- 설정은 파일 < 환경별 파일 < 환경 변수로 겹쳐 타입 있는 구조체로 받고, 컨테이너 종료를 위해 SIGTERM을 기다린다.
- 이 예제에서 LTO·`strip`은 바이너리를 4.4MB에서 2.5MB로 줄였고, distroless 멀티 스테이지 빌드의 최종 이미지는 36.9MB였다.

이 시리즈의 다른 글로 [소유권과 빌림](/2026/12/07/rust-ownership-borrowing/), [라이프타임과 트레이트](/2026/12/07/rust-lifetimes-traits/), [에러 처리와 동시성](/2026/12/07/rust-error-handling-concurrency/), [이터레이터와 클로저](/2026/12/07/rust-iterators-closures/), [async/await와 Tokio](/2026/12/07/rust-async-tokio/), [매크로와 unsafe](/2026/12/07/rust-macros-unsafe/), [스마트 포인터와 내부 가변성](/2026/12/10/rust-smart-pointers/), [제네릭과 트레이트 객체 심화](/2026/12/10/rust-generics-trait-objects/), [Axum과 SQLx로 REST API 만들기](/2026/12/10/rust-axum-rest-api/), [모듈과 Cargo](/2026/12/14/rust-modules-cargo/), [테스트와 벤치마크](/2026/12/14/rust-testing-benchmarks/)가 있다.

## 참고 자료

- [tracing 문서](https://docs.rs/tracing), [tracing-subscriber 문서](https://docs.rs/tracing-subscriber), [tracing-opentelemetry 문서](https://docs.rs/tracing-opentelemetry)
- [OpenTelemetry Rust](https://opentelemetry.io/docs/languages/rust/)
- [metrics 문서](https://docs.rs/metrics), [metrics-exporter-prometheus 문서](https://docs.rs/metrics-exporter-prometheus)
- [tower-http: trace, request_id, catch_panic](https://docs.rs/tower-http/0.7.1/tower_http/)
- [config 크레이트 문서](https://docs.rs/config)
- [The Cargo Book: Profiles](https://doc.rust-lang.org/cargo/reference/profiles.html)
- [Docker Docs: Multi-stage builds](https://docs.docker.com/build/building/multi-stage/), [Cache mounts](https://docs.docker.com/build/cache/optimize/#use-cache-mounts)
- [distroless 이미지](https://github.com/GoogleContainerTools/distroless)
- [Spring Boot Reference: Logging](https://docs.spring.io/spring-boot/reference/features/logging.html), [Externalized Configuration](https://docs.spring.io/spring-boot/reference/features/external-config.html), [Graceful Shutdown](https://docs.spring.io/spring-boot/reference/web/graceful-shutdown.html)
