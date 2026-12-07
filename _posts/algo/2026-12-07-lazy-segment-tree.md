---
title: "Lazy Segment Tree — 구간 갱신과 지연 전파"
subtitle: "구간 전체를 바꾸는 갱신을 O(log N)에 처리하는 법"
layout: post
date: "2026-12-07 02:00:00 +0900"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "algorithm, segment tree, lazy propagation, range update, range query, 지연 전파"
description: "세그먼트 트리에서 구간 갱신을 O(log N)에 처리하는 지연 전파(Lazy Propagation)를 정리합니다. push와 불변식, 구간 덧셈 + 구간 합 Java 구현, 8칸 배열로 tree[]와 lazy[]를 따라가는 예제, 구간 대입과 구간 최솟값으로의 확장, 태그 합성 관점, 자주 하는 실수까지 다룹니다."
series: "알고리즘"
tags:
  - Algorithm
  - Tree
categories:
  - algorithm
---

구간 갱신이 왜 문제인가
---

[Segment tree](/2023/06/19/Segment-tree/) 글의 세그먼트 트리는 **값 하나**를 바꾸고 **구간**의 합을 묻는다. 두 연산 모두 O(log N)이다. 이 글은 그 구조(1번 루트, `node * 2`와 `node * 2 + 1` 자식, `init`/`update`/`sum`)를 안다고 가정한다.

문제는 갱신도 구간 단위로 들어올 때다.

- `update(l, r, v)`: `A[l..r]` 전체에 `v`를 더한다.
- `query(l, r)`: `A[l..r]`의 합을 구한다.

점 갱신만 있는 트리로 이것을 처리하려면 `l`부터 `r`까지 점 갱신을 한 번씩 부른다. 점 갱신 하나가 O(log N)이고 구간 길이가 최대 N이므로 구간 갱신 하나가 **O(N log N)** 이다. 그냥 배열에 직접 더하는 O(N)보다도 느리다.

갱신과 쿼리가 각각 Q개면 O(Q · N log N)이다. N = 10만, Q = 10만이면 감당할 수 없다.

<br>

지연 전파의 아이디어
---

구간 갱신이 비싼 이유는 **리프까지 전부 내려가서** 바꾸기 때문이다. 그런데 노드 하나가 덮는 구간이 갱신 구간에 **완전히 들어가면**, 그 노드의 합은 리프를 보지 않고도 바로 계산된다.

```
구간 [start, end] 전체에 v를 더하면
새 합 = 기존 합 + v × (end - start + 1)
```

그래서 완전히 덮인 노드에서는 이렇게 한다.

1. 그 노드의 합만 위 식으로 고친다.
2. 자식들에게 줄 몫은 `lazy[node]`에 **"아직 안 내려보낸 +v"** 로 적어 두고, 더 내려가지 않는다.

자식의 값이 실제로 필요해지는 순간은 나중에 어떤 연산이 이 노드를 **지나서** 자식 쪽으로 내려갈 때다. 그때 쌓아 둔 `lazy[node]`를 자식 둘에게 한 단계 내려보낸다. 이 동작을 **push**(또는 propagate)라고 부른다.

### 불변식

구현의 모든 줄은 아래 두 문장을 지키기 위해 있다.

- **`tree[node]`는 자기 `lazy[node]`가 이미 반영된 값이다.** 즉 `tree[node]`는 언제나 "이 노드 구간의 진짜 합"이다. 단, 조상에 아직 내려오지 않은 lazy가 있으면 그것은 빠져 있다.
- **자식의 `tree[]`에는 부모의 `lazy[node]`가 반영되어 있지 않다.** 부모가 push해야 비로소 반영된다.

첫 문장 덕분에 완전히 덮인 노드에서 `tree[node]`를 그대로 답으로 돌려줄 수 있다. 두 번째 문장 때문에 자식으로 내려가기 전에는 반드시 push해야 한다.

### 노드를 세 종류로 나눈다

`update`와 `query`는 노드 구간 `[start, end]`와 요청 구간 `[left, right]`의 관계에 따라 갈린다.

| 관계 | 조건 | update | query |
|---|---|---|---|
| 겹치지 않음 | `right < start` 또는 `end < left` | 아무것도 안 함 | 0 반환 |
| 완전히 덮음 | `left <= start` 그리고 `end <= right` | 합을 고치고 lazy에 적어 둔 뒤 멈춤 | `tree[node]` 반환 |
| 걸침 | 그 외 | **push** → 두 자식 재귀 → 합 다시 계산 | **push** → 두 자식 재귀 |

[Segment tree](/2023/06/19/Segment-tree/) 글의 `sum`과 비교하면 바뀐 것은 "걸침"일 때 내려가기 전에 push하는 한 줄과, "완전히 덮음"일 때 update가 멈춘다는 점뿐이다.

<br>

구현 (Java) — 구간 덧셈 + 구간 합
---

배열은 1-indexed(`arr[1..n]`), 트리 배열 크기는 `4 * n`이다. 합은 `long`으로 둔다.

```java
class LazySegTree {
    final int n;
    final long[] tree;  // tree[node] = 구간 합 (자기 lazy는 이미 반영됨)
    final long[] lazy;  // lazy[node] = 자식들에게 아직 내려보내지 않은 "구간 전체 +값"

    LazySegTree(long[] arr) {            // arr는 1-indexed, arr[1..n]
        n = arr.length - 1;
        tree = new long[4 * n];
        lazy = new long[4 * n];
        build(arr, 1, 1, n);
    }

    void build(long[] arr, int node, int start, int end) {
        if (start == end) { tree[node] = arr[start]; return; }
        int mid = (start + end) / 2;
        build(arr, node * 2, start, mid);
        build(arr, node * 2 + 1, mid + 1, end);
        tree[node] = tree[node * 2] + tree[node * 2 + 1];
    }

    // node가 덮는 구간 [start, end] 전체에 val을 더한다: 합은 즉시, 자식 몫은 lazy로 미룬다
    void apply(int node, int start, int end, long val) {
        tree[node] += val * (end - start + 1);
        if (start != end) lazy[node] += val;
    }

    // node에 쌓인 lazy를 두 자식에게 한 단계 내려보낸다
    void push(int node, int start, int end) {
        if (lazy[node] == 0) return;
        int mid = (start + end) / 2;
        apply(node * 2, start, mid, lazy[node]);
        apply(node * 2 + 1, mid + 1, end, lazy[node]);
        lazy[node] = 0;
    }

    void update(int node, int start, int end, int left, int right, long val) {
        if (right < start || end < left) return;                 // 겹치지 않음
        if (left <= start && end <= right) {                     // 완전히 덮음
            apply(node, start, end, val);
            return;
        }
        push(node, start, end);                                  // 걸침: 내려가기 전에 push
        int mid = (start + end) / 2;
        update(node * 2, start, mid, left, right, val);
        update(node * 2 + 1, mid + 1, end, left, right, val);
        tree[node] = tree[node * 2] + tree[node * 2 + 1];
    }

    long query(int node, int start, int end, int left, int right) {
        if (right < start || end < left) return 0;
        if (left <= start && end <= right) return tree[node];
        push(node, start, end);
        int mid = (start + end) / 2;
        return query(node * 2, start, mid, left, right)
             + query(node * 2 + 1, mid + 1, end, left, right);
    }

    void update(int left, int right, long val) { update(1, 1, n, left, right, val); }
    long query(int left, int right) { return query(1, 1, n, left, right); }
}
```

몇 가지 선택의 이유는 이렇다.

- **`apply`를 따로 뺀다.** "구간 전체에 v를 적용한다"는 동작이 update의 완전히 덮음 분기와 push 양쪽에서 똑같이 쓰인다. 한 곳에 모아 두면 뒤에서 연산을 바꿀 때 `apply`와 `push`만 고치면 된다.
- **리프에는 lazy를 쌓지 않는다.** 리프는 내려보낼 자식이 없다. `start != end` 검사가 그 역할이다.
- **update는 돌아오면서 부모 합을 다시 계산한다.** 자식 중 일부만 바뀌었으므로 `tree[node] = 왼쪽 + 오른쪽`으로 갱신한다. 이 시점에는 방금 push로 `lazy[node]`가 0이 되었으므로 불변식이 유지된다.

<br>

예제 따라가기
---

배열 `A = [3, 1, 4, 1, 5, 9, 2, 6]`(인덱스 1..8)에 아래 연산을 차례로 실행한다.

1. `update(3, 8, +2)`
2. `query(4, 6)`
3. `update(1, 4, -1)`

n = 8이면 노드 1..15만 쓰인다. 아래 표는 각 연산이 끝난 뒤의 `tree / lazy`다. 리프(노드 8..15)에는 lazy가 없으므로 `tree`만 적었다. 바뀐 칸은 굵게 표시했다. 표의 값은 위 코드를 실제로 실행해 덤프한 결과다.

| node | 구간 | build 직후 | ① update(3, 8, +2) | ② query(4, 6) | ③ update(1, 4, -1) |
|---|---|---|---|---|---|
| 1 | 1-8 | 31 / 0 | **43** / 0 | 43 / 0 | **39** / 0 |
| 2 | 1-4 | 9 / 0 | **13** / 0 | 13 / 0 | **9** / **-1** |
| 3 | 5-8 | 22 / 0 | **30** / **2** | 30 / **0** | 30 / 0 |
| 4 | 1-2 | 4 / 0 | 4 / 0 | 4 / 0 | 4 / 0 |
| 5 | 3-4 | 5 / 0 | **9** / **2** | 9 / **0** | 9 / 0 |
| 6 | 5-6 | 14 / 0 | 14 / 0 | **18** / **2** | 18 / 2 |
| 7 | 7-8 | 8 / 0 | 8 / 0 | **12** / **2** | 12 / 2 |
| 8 | 1 | 3 | 3 | 3 | 3 |
| 9 | 2 | 1 | 1 | 1 | 1 |
| 10 | 3 | 4 | 4 | **6** | 6 |
| 11 | 4 | 1 | 1 | **3** | 3 |
| 12 | 5 | 5 | 5 | 5 | 5 |
| 13 | 6 | 9 | 9 | 9 | 9 |
| 14 | 7 | 2 | 2 | 2 | 2 |
| 15 | 8 | 6 | 6 | 6 | 6 |

### ① update(3, 8, +2)

| 방문 노드 | 관계 | 동작 |
|---|---|---|
| 1 [1-8] | 걸침 | push(lazy 0이라 할 일 없음), 두 자식으로 |
| 2 [1-4] | 걸침 | push(할 일 없음), 두 자식으로 |
| 4 [1-2] | 겹치지 않음 | 돌아감 |
| 5 [3-4] | 완전히 덮음 | `tree = 5 + 2 × 2 = 9`, `lazy = 2`, 멈춤 |
| 2로 복귀 | | `tree[2] = 4 + 9 = 13` |
| 3 [5-8] | 완전히 덮음 | `tree = 22 + 2 × 4 = 30`, `lazy = 2`, 멈춤 |
| 1로 복귀 | | `tree[1] = 13 + 30 = 43` |

여섯 칸을 바꿨지만 방문한 노드는 다섯 개다. 리프 10, 11, 12~15는 그대로이고, 노드 5와 3의 `lazy = 2`가 "아래 칸들에 2씩 더해야 한다"는 사실을 기억한다. 이때 노드 1, 2, 3, 5의 `tree`는 이미 정확하다(불변식의 첫 문장).

### ② query(4, 6)

실제 배열은 `[3, 1, 6, 3, 7, 11, 4, 8]`이므로 답은 `3 + 7 + 11 = 21`이어야 한다.

| 방문 노드 | 관계 | 동작 |
|---|---|---|
| 1 [1-8] | 걸침 | push(할 일 없음) |
| 2 [1-4] | 걸침 | push(할 일 없음) |
| 4 [1-2] | 겹치지 않음 | 0 |
| 5 [3-4] | 걸침 | **push**: 노드 10 = 4 + 2 = 6, 노드 11 = 1 + 2 = 3, `lazy[5] = 0` |
| 10 [3] | 겹치지 않음 | 0 |
| 11 [4] | 완전히 덮음 | **3** |
| 3 [5-8] | 걸침 | **push**: 노드 6 = 14 + 2 × 2 = 18, 노드 7 = 8 + 2 × 2 = 12, 둘 다 `lazy = 2`, `lazy[3] = 0` |
| 6 [5-6] | 완전히 덮음 | **18** |
| 7 [7-8] | 겹치지 않음 | 0 |

결과는 `3 + 18 = 21`이다. 노드 6은 push로 값이 맞춰졌으니 바로 18을 돌려주고, 더 내려가지 않는다. 그래서 리프 12, 13은 여전히 5, 9로 남아 있고 그 몫은 `lazy[6] = 2`가 들고 있다. 쿼리도 트리를 바꾼다는 점이 일반 세그먼트 트리와 다르다.

### ③ update(1, 4, -1)

노드 1은 걸침이므로 push(할 일 없음) 후 내려간다. 노드 2 [1-4]는 완전히 덮이므로 `tree = 13 + (-1) × 4 = 9`, `lazy = -1`로 끝난다. 노드 1은 `9 + 30 = 39`다. 실제 배열 `[2, 0, 5, 2, 7, 11, 4, 8]`의 합도 39다.

이 상태에서 `query(3, 3)`을 부르면 노드 2가 push되며 노드 4, 5에 -1씩이 적용되고, 노드 5가 다시 push되어 노드 10이 `6 - 1 = 5`가 된다. 실행 결과도 5였다.

<br>

왜 O(log N)인가
---

update와 query 모두 **한 깊이에서 최대 4개의 노드만 방문한다**는 것이 핵심이다.

- 요청 구간 `[left, right]`는 연속 구간이다. 한 깊이의 노드들은 서로 겹치지 않고 배열을 빈틈없이 나누므로, 그중 **걸침** 상태가 될 수 있는 노드는 `left`를 포함하는 노드와 `right`를 포함하는 노드, 최대 2개다. 그 사이에 있는 노드는 완전히 덮이고, 바깥 노드는 겹치지 않는다.
- 다음 깊이로 재귀가 이어지는 것은 걸침 노드뿐이다. 걸침 노드 2개가 각각 자식 2개를 부르므로 한 깊이에서 방문하는 노드는 최대 4개다.
- push는 걸침 노드에서 한 번, 자식 둘에게 O(1) 작업이다.

깊이는 ⌈log₂ N⌉ + 1이므로 연산 하나가 O(log N)이다. 구간 갱신 Q개와 쿼리 Q개를 합쳐 O(N + Q log N)이고, 메모리는 `tree`와 `lazy` 두 배열로 O(N)이다.

| 연산 | 점 갱신 세그먼트 트리 | Lazy 세그먼트 트리 |
|---|---|---|
| 점 갱신 | O(log N) | O(log N) (길이 1 구간 갱신) |
| 구간 갱신 | O(N log N) | O(log N) |
| 구간 쿼리 | O(log N) | O(log N) |
| 메모리 | 배열 1개 (4N) | 배열 2개 이상 (4N씩) |

<br>

확장 1 — 구간 대입이 섞일 때
---

"`A[l..r]`을 모두 `v`로 바꾼다"는 **대입**도 같은 틀로 처리한다. 덧셈과 대입이 함께 들어오면 lazy 하나로는 부족하다. 태그를 이렇게 정의한다.

```
태그 (isSet, s, a)의 의미:  x  →  (isSet ? s : x) + a
```

"먼저 대입할지 정하고, 그다음 더한다"는 함수다. 태그가 없는 상태는 `(false, -, 0)`, 즉 항등 함수다.

### 합성 순서: 대입은 덧셈을 지운다

이미 태그가 있는 노드에 새 태그가 오면 두 함수를 합성해야 한다. 새 태그를 나중에 적용한다.

| 기존 태그 | 새로 온 연산 | 합성 결과 | 이유 |
|---|---|---|---|
| `(isSet, s, a)` | 덧셈 `+b` | `(isSet, s, a + b)` | 더한 뒤 또 더하면 더한 값이 누적된다 |
| `(isSet, s, a)` | 대입 `= t` | `(true, t, 0)` | 대입은 이전에 무엇이 있었든 덮어쓴다. 쌓인 덧셈도 버린다 |

순서를 반대로 보면 틀린다. "대입 = 5 뒤에 +3"은 8이지만, "+3 뒤에 대입 = 5"는 5다.

### 구현 (Java)

```java
class AssignAddSum {
    final int n;
    final long[] tree;      // 구간 합
    final boolean[] hasSet; // 대입 태그가 있는가
    final long[] setVal;    // 대입할 값 (hasSet일 때만 의미 있음)
    final long[] add;       // 대입 뒤에 더할 값

    AssignAddSum(long[] arr) {
        n = arr.length - 1;
        tree = new long[4 * n];
        hasSet = new boolean[4 * n];
        setVal = new long[4 * n];
        add = new long[4 * n];
        build(arr, 1, 1, n);
    }

    void build(long[] arr, int node, int start, int end) {
        if (start == end) { tree[node] = arr[start]; return; }
        int mid = (start + end) / 2;
        build(arr, node * 2, start, mid);
        build(arr, node * 2 + 1, mid + 1, end);
        tree[node] = tree[node * 2] + tree[node * 2 + 1];
    }

    // 태그 (isSet, s, a)를 node 구간 전체에 적용하고, 기존 태그와 합성한다
    void apply(int node, int start, int end, boolean isSet, long s, long a) {
        long len = end - start + 1;
        if (isSet) {
            tree[node] = s * len;
            if (start != end) { hasSet[node] = true; setVal[node] = s; add[node] = 0; } // 대입이 이전 add를 지운다
        }
        if (a != 0) {
            tree[node] += a * len;
            if (start != end) add[node] += a;   // 대입 태그가 있으면 그 뒤에 더해진다
        }
    }

    void push(int node, int start, int end) {
        if (!hasSet[node] && add[node] == 0) return;
        int mid = (start + end) / 2;
        apply(node * 2, start, mid, hasSet[node], setVal[node], add[node]);
        apply(node * 2 + 1, mid + 1, end, hasSet[node], setVal[node], add[node]);
        hasSet[node] = false;
        add[node] = 0;
    }

    void update(int node, int start, int end, int left, int right, boolean isSet, long s, long a) {
        if (right < start || end < left) return;
        if (left <= start && end <= right) { apply(node, start, end, isSet, s, a); return; }
        push(node, start, end);
        int mid = (start + end) / 2;
        update(node * 2, start, mid, left, right, isSet, s, a);
        update(node * 2 + 1, mid + 1, end, left, right, isSet, s, a);
        tree[node] = tree[node * 2] + tree[node * 2 + 1];
    }

    long query(int node, int start, int end, int left, int right) {
        if (right < start || end < left) return 0;
        if (left <= start && end <= right) return tree[node];
        push(node, start, end);
        int mid = (start + end) / 2;
        return query(node * 2, start, mid, left, right)
             + query(node * 2 + 1, mid + 1, end, left, right);
    }

    void assign(int l, int r, long v) { update(1, 1, n, l, r, true, v, 0); }
    void add(int l, int r, long v)    { update(1, 1, n, l, r, false, 0, v); }
    long sum(int l, int r)            { return query(1, 1, n, l, r); }
}
```

"대입 태그가 있는가"를 `boolean[] hasSet`으로 따로 둔 이유는 뒤의 "자주 하는 실수"에서 다룬다. push에서 자식에게 `(hasSet, setVal, add)`를 통째로 넘기면, 자식의 `apply`가 대입 → 덧셈 순서로 합성까지 해 준다.

같은 배열 `[3, 1, 4, 1, 5, 9, 2, 6]`에 `add(1, 8, 10)` → `assign(3, 6, 0)` → `add(1, 4, 1)`을 실행하면 원소는 `[14, 12, 1, 1, 0, 0, 12, 16]`이 되고 `sum(1, 8) = 56`, `sum(3, 4) = 2`, `sum(5, 6) = 0`이 나온다(실행 결과).

<br>

확장 2 — 구간 덧셈 + 구간 최솟값
---

집계를 합에서 최솟값으로 바꾸면 달라지는 곳은 세 군데다.

```java
void apply(int node, int start, int end, long val) {
    tree[node] += val;                      // 최솟값에는 길이를 곱하지 않는다
    if (start != end) lazy[node] += val;
}

// build, update의 합치기
tree[node] = Math.min(tree[node * 2], tree[node * 2 + 1]);

// query
if (right < start || end < left) return Long.MAX_VALUE;   // min의 항등원
// ...
return Math.min(query(node * 2, start, mid, left, right),
                query(node * 2 + 1, mid + 1, end, left, right));
```

구간 전체에 `v`를 더하면 최솟값도 정확히 `v`만큼 움직인다. 원소가 몇 개든 상관없으므로 **길이를 곱하지 않는다**. 합에서는 `v × 길이`, 최솟값에서는 `v`다. 이 차이가 다음 절의 핵심이다.

예제 배열에 `update(3, 8, +2)`, `update(1, 4, -1)`을 적용하면 배열은 `[2, 0, 5, 2, 7, 11, 4, 8]`이고, `min(1, 8) = 0`, `min(3, 8) = 2`, `min(5, 8) = 4`가 나온다(실행 결과).

<br>

일반화 — 집계값과 태그로 보기
---

세 구현을 나란히 놓으면 바뀌는 부분이 정해져 있다.

| 구성 요소 | 덧셈 + 합 | 대입·덧셈 + 합 | 덧셈 + 최솟값 |
|---|---|---|---|
| 집계값 `tree` | 합 | 합 | 최솟값 |
| 집계 합치기 | `+` | `+` | `min` |
| 집계 항등원 (겹치지 않을 때) | 0 | 0 | `Long.MAX_VALUE` |
| 태그 `lazy` | 더할 값 `a` | `(isSet, s, a)` | 더할 값 `a` |
| 빈 태그 | `a = 0` | `isSet = false, a = 0` | `a = 0` |
| 태그 합성 (old 뒤에 new) | `a_old + a_new` | 새 것이 대입이면 `(true, t, 0)`, 덧셈이면 `a`에 누적 | `a_old + a_new` |
| 태그를 집계에 적용 | `합 + a × 길이` | `(isSet ? s × 길이 : 합) + a × 길이` | `최솟값 + a` |

정리하면 Lazy 세그먼트 트리가 성립하려면 세 가지가 필요하다.

1. **집계값이 결합법칙을 만족한다.** 일반 세그먼트 트리와 같은 조건이다(합, 최솟값, 최댓값, XOR, gcd...).
2. **태그끼리 합성할 수 있다.** 태그 두 개를 연달아 적용한 효과를 태그 하나로 표현할 수 있어야 lazy 칸 하나에 담을 수 있다. 덧셈 + 덧셈 = 덧셈, 대입 뒤 덧셈 = `(대입, 덧셈)` 쌍처럼 닫혀 있어야 한다.
3. **태그를 집계값에 바로 적용할 수 있다.** 리프를 보지 않고 노드의 집계값만으로 새 집계값을 계산해야 한다. 이때 **구간 길이**가 필요한지는 연산 조합마다 다르다. 합은 길이가 필요하고, 최솟값은 필요 없다.

조건 3이 깨지는 예가 "구간 덧셈 + 구간 제곱합"처럼 보이지만, 이것은 `Σx`를 함께 들고 있으면 `Σ(x + a)² = Σx² + 2aΣx + a²·길이`로 풀린다. 반대로 "구간에 `x → x mod v`를 적용하고 합을 구하라"는 노드의 합만으로는 새 합을 알 수 없어서, 이 틀만으로는 풀리지 않는다.

<br>

자주 하는 실수
---

아래 출력은 모두 본문 예제 배열 `[3, 1, 4, 1, 5, 9, 2, 6]`에 일부러 버그를 넣어 실행한 결과다.

### 1. query에서 push를 빼먹는다

update에만 push를 넣고 query에서는 빼먹는 경우가 많다. `update(3, 8, +2)` 뒤 `query(4, 6)`의 정답은 21인데, push 없는 query는 **15**를 돌려줬다. 노드 5의 lazy가 내려오지 않아 노드 11이 1(정답 3)로, 노드 3의 lazy가 내려오지 않아 노드 6이 14(정답 18)로 남아 있었기 때문이다. `1 + 14 = 15`.

"쿼리는 읽기만 하니 트리를 건드리면 안 된다"는 직관이 원인이다. 걸침 노드에서 자식으로 내려가는 모든 경로에 push가 있어야 한다.

### 2. 합이 int를 넘는다

원소 10만 개 구간에 10억을 더하면 합은 10^14이다. `int`로 계산한 루트 값은 **276447232**가 나왔다. `tree`를 `long[]`으로 두는 것만으로는 부족하다는 점에 주의한다. `val`과 `end - start + 1`이 모두 `int`면 곱셈이 `int`로 먼저 넘친 뒤에 `long`에 더해진다. 본문 코드는 `val`을 `long`으로 받아 곱셈 자체가 `long`으로 일어나게 했다.

### 3. 대입 태그의 "없음"을 0으로 표시한다

`setVal[node] == 0`을 "대입 태그 없음"으로 쓰면 **0으로 대입**하는 연산이 태그 없음과 구별되지 않는다. `[5, 5, 5, 5]`에 `assign(1, 4, 0)`을 한 뒤:

| 구현 | sum(1, 4) | sum(1, 1) |
|---|---|---|
| `hasSet[]` 사용 | 0 | 0 |
| 0을 센티널로 사용 | 0 | **5** |

루트는 `0 × 4 = 0`으로 맞게 바뀌지만, push가 "태그 없음"으로 판단해 자식에게 대입을 내려보내지 않는다. 그래서 루트만 보는 쿼리는 맞고 아래로 내려가는 쿼리만 틀린다. 테스트에서 잘 안 잡히는 이유다.

`-1`이나 `Long.MIN_VALUE` 같은 다른 센티널도 그 값이 입력으로 들어오면 똑같이 깨진다. 값 범위가 보장되지 않으면 본문처럼 `boolean` 배열을 따로 둔다.

### 4. apply에서 구간 길이를 잘못 쓴다

합 트리의 `apply`에서 길이를 곱하지 않으면(최솟값 트리를 복사해 오면 자주 생긴다) `update(3, 8, +2)` 뒤 `query(1, 8)`이 정답 43 대신 **35**를 돌려줬다. 반대로 최솟값 트리에 길이를 곱해도 틀린다.

길이는 `apply`가 받은 `[start, end]`로 계산해야 한다. push에서 왼쪽 자식은 `[start, mid]`, 오른쪽 자식은 `[mid + 1, end]`이고, 부모 길이나 갱신 요청 구간 `[left, right]`의 길이를 넘기면 틀린다.

### 5. 대입과 덧셈의 합성 순서를 뒤집는다

대입 태그를 적용할 때 기존 `add`를 0으로 지우지 않으면, 대입 이전에 쌓인 덧셈이 대입 뒤에 살아남는다. 반대로 덧셈을 적용할 때 대입 태그를 지우면 대입이 사라진다. "대입은 덧셈을 지우고, 덧셈은 대입 뒤에 쌓인다"를 `apply` 한 곳에서만 처리하면 이런 실수가 줄어든다.

<br>

검증 방법
---

이 글의 세 구현(덧셈 + 합, 대입·덧셈 + 합, 덧셈 + 최솟값)은 길이 1~40의 무작위 배열 2,000개에 무작위 연산 200개씩, 구조마다 40만 번의 연산을 실행해 배열을 직접 고치는 브루트포스와 결과를 비교했다(OpenJDK 17). 대입 쪽은 0으로 대입하는 경우를 일부러 섞었다. 불일치는 없었다.

Lazy 세그먼트 트리는 버그가 특정 순서의 연산에서만 드러나는 경우가 많다. 직접 구현했다면 이런 무작위 대조 테스트를 한 번 돌려 보는 편이 손으로 예제를 확인하는 것보다 빠르다.

<br>

연습 문제
---

| 유형 | 핵심 | 문제 |
|---|---|---|
| 구간 덧셈 + 구간 합 | 본문 코드 그대로 | 백준 10999 구간 합 구하기 2 |
| 구간 덧셈 + 점 조회 | Lazy로도 풀리지만 차분 배열 + 펜윅 트리로도 풀린다. 값이 약 10^11까지 커지므로 `long`이 필요하다(실수 2 참고) | 백준 16975 수열과 쿼리 21 |
| 구간 반전 + 켜진 개수 | 반전 두 번은 항등. 적용은 `길이 - 합` | 백준 1395 스위치 |
| 구간 XOR + 구간 XOR | 같은 값을 짝수 번 XOR하면 0. 적용할 때 길이의 홀짝을 본다. 인덱스가 0부터 시작하는 문제다 | 백준 12844 XOR |
| 여러 갱신의 합성 | 덧셈·곱셈 등 여러 갱신을 태그 하나로 합성 | 백준 13925 수열과 쿼리 13 |

백준 1395와 12844는 "태그를 집계에 적용할 때 길이가 필요한가"를 다른 방식으로 보여 준다. 스위치는 `길이 - 합`, XOR은 길이의 홀짝만 본다.

<br>

정리
---

- 점 갱신 세그먼트 트리로 구간 갱신을 하면 연산 하나가 O(N log N)이다.
- **지연 전파**는 완전히 덮인 노드에서 합만 고치고 자식 몫은 `lazy`에 미뤄 둔다. 자식으로 내려가야 할 때만 **push**로 한 단계 내려보낸다.
- 불변식: **노드 값에는 자기 lazy가 이미 반영되어 있고, 자식 값에는 반영되어 있지 않다.** 그래서 걸침 노드에서 내려가기 전에는 update든 query든 항상 push한다.
- 한 깊이에서 최대 4개 노드만 방문하므로 구간 갱신과 구간 쿼리가 모두 O(log N)이다.
- 다른 연산으로 확장할 때 바꾸는 것은 **집계 합치기, 항등원, 태그 합성, 태그 적용** 네 가지다. 태그 적용에 구간 길이가 필요한지는 연산마다 다르다.
- 구간 대입은 "대입이 덧셈을 지운다"는 합성 순서를 지키고, "태그 없음"을 값 센티널이 아닌 별도 플래그로 표시한다.

<br>

References
---

- [CP-Algorithms - Segment Tree (Range updates, Lazy Propagation)](https://cp-algorithms.com/data_structures/segment_tree.html#range-updates-lazy-propagation)
- [Wikipedia - Segment tree](https://en.wikipedia.org/wiki/Segment_tree)

---

## 관련 포스트

- [Segment tree](/2023/06/19/Segment-tree/)
- [LCA(최소 공통 조상)와 Sparse Table](/2026/12/07/lca-sparse-table/)
