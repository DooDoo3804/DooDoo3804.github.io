---
title: "LCA(최소 공통 조상)와 Sparse Table"
subtitle: "Binary Lifting으로 LCA를 O(log N)에, Sparse Table로 RMQ를 O(1)에"
layout: post
date: "2026-12-07"
author: "DoYoon Kim"
header-style: text
catalog: true
keywords: "algorithm, LCA, lowest common ancestor, binary lifting, sparse table, RMQ, euler tour"
description: "트리의 최소 공통 조상(LCA)을 Binary Lifting으로 O(log N)에 구하는 방법과, Sparse Table로 구간 최솟값(RMQ)을 O(1)에 구하는 방법을 Java 구현과 손으로 따라가는 예제로 정리합니다. Euler Tour + Sparse Table, 세그먼트 트리와의 비교, 자주 하는 실수까지 다룹니다."
series: "알고리즘"
tags:
  - Algorithm
  - Tree
categories:
  - algorithm
---

LCA란
---

루트가 있는 트리에서 두 정점 `u`, `v`의 **최소 공통 조상(LCA, Lowest Common Ancestor)** 은 `u`와 `v`를 모두 자손으로 가지는 정점 중 가장 깊은 정점이다. 정점 자신도 자기의 조상으로 친다. 그래서 `u`가 `v`의 조상이면 `LCA(u, v) = u`다.

이 글 전체에서 아래 트리(정점 11개, 루트 1)를 예제로 쓴다.

```
                1              depth 0
             /  |  \
            2   3   4          depth 1
           / \       \
          5   6       7        depth 2
          |          / \
          8         9   10     depth 3
          |
          11                   depth 4
```

- `LCA(9, 10) = 7`
- `LCA(11, 6) = 2`
- `LCA(11, 10) = 1`
- `LCA(8, 2) = 2` (2가 8의 조상이므로)

### 어디에 쓰는가

LCA 자체보다 LCA를 거쳐 얻는 값이 더 자주 필요하다.

- **두 정점 사이 거리**: `dist(u, v) = depth[u] + depth[v] - 2 × depth[LCA(u, v)]`. 간선에 가중치가 있으면 depth 대신 루트로부터의 거리를 쓴다.
- **경로 위 최댓값/최솟값**: `u → LCA → v` 경로를 두 토막으로 나눠 각각 집계한다.
- **조상 판별, k번째 조상 찾기**: Binary Lifting 테이블을 그대로 재사용한다.

문제는 쿼리가 많을 때다. 정점 10만 개, 쿼리 10만 개 같은 입력에서는 쿼리 하나를 O(N)으로 처리하면 최악의 경우 10만 × 10만 = 100억 번의 이동이 필요하다.

<br>

순진한 방법과 그 비용
---

가장 먼저 떠오르는 방법은 이렇다.

1. 더 깊은 쪽 정점을 부모로 한 칸씩 올려 두 정점의 깊이를 맞춘다.
2. 두 정점이 같아질 때까지 둘 다 부모로 한 칸씩 올린다.

```java
int naiveLca(int a, int b) {
    while (depth[a] > depth[b]) a = parent[a];
    while (depth[b] > depth[a]) b = parent[b];
    while (a != b) {
        a = parent[a];
        b = parent[b];
    }
    return a;
}
```

코드는 짧고 정확하다. 하지만 한 칸씩 오르므로 쿼리 하나가 O(트리 높이)이고, 일자로 늘어진 트리에서는 높이가 N - 1이다. 쿼리가 Q개면 O(NQ)다.

개선 아이디어는 "한 칸씩" 대신 **2의 거듭제곱 칸씩** 뛰는 것이다. 어떤 정수든 2의 거듭제곱의 합으로 나타낼 수 있으므로(이진수), 13칸을 올라가야 하면 8 + 4 + 1칸, 세 번만 뛰면 된다. 이것이 Binary Lifting이다.

<br>

Binary Lifting
---

### parent 테이블

`parent[k][v]`를 **정점 `v`의 2^k번째 조상**으로 정의한다. 조상이 없으면 0(존재하지 않는 정점 번호)을 넣는다.

- `parent[0][v]`는 바로 위 부모다. DFS나 BFS 한 번으로 채운다.
- 2^k칸은 2^(k-1)칸을 두 번 뛴 것이다. 그래서 아래 점화식이 성립한다.

```
parent[k][v] = parent[k-1][ parent[k-1][v] ]
```

`k`는 몇까지 필요할까? 깊이 차이는 최대 N - 1이므로, 2^LOG > N - 1을 만족하는 LOG개의 행(k = 0 .. LOG-1)이 있으면 어떤 깊이 차이든 이진수로 표현할 수 있다. 아래 구현은 2^LOG > N이 되도록 잡는다. N = 11이면 LOG = 4다.

예제 트리의 테이블은 다음과 같다. 아래 값은 뒤에 나오는 Java 코드를 실제로 실행해 출력한 결과다.

| v | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| depth | 0 | 1 | 1 | 1 | 2 | 2 | 2 | 3 | 3 | 3 | 4 |
| parent[0] (1칸 위) | 0 | 1 | 1 | 1 | 2 | 2 | 4 | 5 | 7 | 7 | 8 |
| parent[1] (2칸 위) | 0 | 0 | 0 | 0 | 1 | 1 | 1 | 2 | 4 | 4 | 5 |
| parent[2] (4칸 위) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| parent[3] (8칸 위) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

점화식이 맞는지 한 칸만 확인해 보자. `parent[1][11] = parent[0][parent[0][11]] = parent[0][8] = 5`. 11에서 두 칸 위(11 → 8 → 5)가 5이므로 맞다. `parent[2][11] = parent[1][parent[1][11]] = parent[1][5] = 1`이고, 11에서 네 칸 위도 1이다.

0은 "조상 없음"을 뜻하는 센티널이고, `parent[k][0] = 0`이다. 루트를 넘어서 뛰면 0에 도착해서 계속 0에 머문다. 이 성질 덕분에 뒤의 쿼리 코드에서 범위 검사를 따로 하지 않아도 된다.

### 쿼리 1단계: 깊이 맞추기

깊은 쪽을 `a`라고 하고, 깊이 차이 `diff = depth[a] - depth[b]`를 이진수로 본다. 켜진 비트 `k`마다 `a = parent[k][a]`로 2^k칸 뛴다.

이 단계가 끝났을 때 `a == b`면 `b`가 원래 `a`의 조상이었다는 뜻이고, 그대로 답이다.

### 쿼리 2단계: 함께 올라가기

깊이가 같아졌지만 서로 다른 두 정점을 동시에 올린다. 여기서 핵심 규칙은 다음과 같다.

> 큰 k부터 작은 k 순서로, `parent[k][a] != parent[k][b]`일 때만 둘 다 2^k칸 뛴다.

조상이 **같아지는** 점프는 하지 않는다. 같아진 지점이 LCA일 수도 있지만, LCA보다 더 위의 공통 조상일 수도 있어서 구분할 수 없기 때문이다. 대신 "조상이 아직 다른" 가장 높은 지점까지만 올라간다. 루프가 끝나면 `a`와 `b`는 LCA의 서로 다른 두 자식이 되고, 답은 `parent[0][a]`다.

### 예제 따라가기: LCA(11, 10)

| 단계 | 상태 | 판단 |
|---|---|---|
| 시작 | a = 11 (depth 4), b = 10 (depth 3) | diff = 1 = 이진수 `1` |
| 깊이 맞추기, k = 0 | a = parent[0][11] = **8** | 이제 a = 8, b = 10, 둘 다 depth 3 |
| a == b? | 8 ≠ 10 | 2단계로 |
| k = 3 | parent[3][8] = 0, parent[3][10] = 0 | 같음 → 뛰지 않음 |
| k = 2 | parent[2][8] = 0, parent[2][10] = 0 | 같음 → 뛰지 않음 |
| k = 1 | parent[1][8] = 2, parent[1][10] = 4 | 다름 → **a = 2, b = 4** |
| k = 0 | parent[0][2] = 1, parent[0][4] = 1 | 같음 → 뛰지 않음 |
| 결과 | parent[0][2] = **1** | LCA(11, 10) = 1 |

k = 3, 2에서는 두 정점 모두 루트를 넘어 0에 도착하므로 "같음"으로 판정되어 건너뛴다. 센티널 0이 범위 검사를 대신하는 장면이다.

### 예제 따라가기: LCA(11, 6)

| 단계 | 상태 | 판단 |
|---|---|---|
| 시작 | a = 11 (depth 4), b = 6 (depth 2) | diff = 2 = 이진수 `10` |
| 깊이 맞추기, k = 1 | a = parent[1][11] = **5** | 이제 a = 5, b = 6, 둘 다 depth 2 |
| a == b? | 5 ≠ 6 | 2단계로 |
| k = 3, 2 | 둘 다 0 | 같음 → 뛰지 않음 |
| k = 1 | parent[1][5] = 1, parent[1][6] = 1 | 같음 → 뛰지 않음 |
| k = 0 | parent[0][5] = 2, parent[0][6] = 2 | 같음 → 뛰지 않음 |
| 결과 | parent[0][5] = **2** | LCA(11, 6) = 2 |

2단계에서 한 번도 뛰지 않았다. 5와 6이 이미 LCA의 바로 아래 자식이기 때문이다.

<br>

Binary Lifting 구현 (Java)
---

정점 번호는 1..N, 0은 "조상 없음"이다. `parent[0]`과 `depth`는 재귀 DFS 대신 **BFS**로 채운다. 이유는 뒤의 "자주 하는 실수"에서 다룬다.

```java
import java.util.*;

class BinaryLiftingLCA {
    final int n, LOG;
    final int[][] parent;   // parent[k][v] = v의 2^k번째 조상 (없으면 0)
    final int[] depth;
    final List<Integer>[] adj;

    @SuppressWarnings("unchecked")
    BinaryLiftingLCA(int n) {          // 정점 번호 1..n, 0은 "조상 없음"
        this.n = n;
        int log = 1;
        while ((1 << log) <= n) log++; // 2^LOG > n 이 되도록
        this.LOG = log;
        parent = new int[LOG][n + 1];
        depth = new int[n + 1];
        adj = new List[n + 1];
        for (int i = 0; i <= n; i++) adj[i] = new ArrayList<>();
    }

    void addEdge(int u, int v) {
        adj[u].add(v);
        adj[v].add(u);
    }

    // BFS로 depth와 parent[0]을 채운 뒤, 점화식으로 나머지 행을 채운다
    void build(int root) {
        boolean[] visited = new boolean[n + 1];
        ArrayDeque<Integer> queue = new ArrayDeque<>();
        queue.add(root);
        visited[root] = true;
        while (!queue.isEmpty()) {
            int u = queue.poll();
            for (int v : adj[u]) {
                if (visited[v]) continue;
                visited[v] = true;
                depth[v] = depth[u] + 1;
                parent[0][v] = u;
                queue.add(v);
            }
        }
        for (int k = 1; k < LOG; k++) {
            for (int v = 1; v <= n; v++) {
                parent[k][v] = parent[k - 1][parent[k - 1][v]];
            }
        }
    }

    int lca(int a, int b) {
        if (depth[a] < depth[b]) { int t = a; a = b; b = t; }

        // 1) 깊이 맞추기: 깊이 차이를 2진수로 보고 켜진 비트만큼 점프
        int diff = depth[a] - depth[b];
        for (int k = 0; k < LOG; k++) {
            if ((diff & (1 << k)) != 0) a = parent[k][a];
        }
        if (a == b) return a;

        // 2) 함께 올라가기: 조상이 달라지는 동안만 큰 점프부터 시도
        for (int k = LOG - 1; k >= 0; k--) {
            if (parent[k][a] != parent[k][b]) {
                a = parent[k][a];
                b = parent[k][b];
            }
        }
        return parent[0][a];
    }
}
```

`build`에서 `k` 바깥, `v` 안쪽 순서로 도는 점에 주의한다. `parent[k][v]`를 계산할 때 필요한 `parent[k-1][*]` 행 전체가 이미 채워져 있어야 하기 때문이다. BFS 순서와 상관없이 행 단위로 채우면 항상 안전하다.

### 사용 예시

```java
public static void main(String[] args) {
    BinaryLiftingLCA t = new BinaryLiftingLCA(11);
    int[][] edges = { {1, 2}, {1, 3}, {1, 4}, {2, 5}, {2, 6}, {4, 7}, {5, 8}, {7, 9}, {7, 10}, {8, 11} };
    for (int[] e : edges) t.addEdge(e[0], e[1]);
    t.build(1);

    System.out.println(t.lca(11, 6));   // 2
    System.out.println(t.lca(11, 10));  // 1
    System.out.println(t.lca(9, 10));   // 7
    System.out.println(t.lca(8, 2));    // 2 (2가 8의 조상)
}
```

### 복잡도

| 항목 | 복잡도 |
|---|---|
| 전처리 (BFS + 테이블) | O(N log N) |
| 쿼리 | O(log N) |
| 메모리 | O(N log N) |

N = 10만이면 LOG = 17이고, `int` 테이블은 17 × 100,001칸이다.

<br>

Sparse Table
---

이제 다른 문제를 보자. 값이 바뀌지 않는 배열에서 "구간 `[l, r]`의 최솟값"을 묻는 쿼리가 많이 들어온다. 이것이 **RMQ(Range Minimum Query)** 다.

값이 바뀐다면 [세그먼트 트리](/2023/06/19/Segment-tree/)로 갱신과 쿼리를 모두 O(log N)에 처리한다. 값이 **절대 바뀌지 않는다면**, 전처리를 O(N log N)으로 조금 더 하는 대신 쿼리를 O(1)로 줄일 수 있다. 이것이 Sparse Table이다.

### 아이디어: 길이가 2의 거듭제곱인 구간만 미리 계산

`st[k][i]`를 **`i`에서 시작하는 길이 2^k 구간의 최솟값**으로 정의한다. 즉 `min(arr[i .. i + 2^k - 1])`이다.

길이 2^k 구간은 길이 2^(k-1) 구간 두 개를 이어 붙인 것이므로 점화식은 Binary Lifting과 같은 모양이다.

```
st[0][i] = arr[i]
st[k][i] = min( st[k-1][i], st[k-1][i + 2^(k-1)] )
```

Binary Lifting의 `parent[k][v]`는 "v에서 2^k칸 위", Sparse Table의 `st[k][i]`는 "i부터 2^k칸"이다. 둘 다 "2^k 크기의 답을 2^(k-1) 크기의 답 두 개로 만든다"는 같은 구조다.

### 쿼리: 겹쳐도 되는 두 구간

구간 `[l, r]`의 길이를 `len = r - l + 1`, `k = floor(log2(len))`이라 하자. 그러면 2^k ≤ len < 2^(k+1)이다. 이때

- 왼쪽 끝에서 시작하는 구간 `[l, l + 2^k - 1]`
- 오른쪽 끝에서 끝나는 구간 `[r - 2^k + 1, r]`

두 구간은 합쳐서 `[l, r]` 전체를 덮는다(각각 길이가 len의 절반 이상이므로). 대신 가운데가 **겹칠 수 있다**.

```
query(l, r) = min( st[k][l], st[k][r - 2^k + 1] )
```

겹친 부분의 원소가 두 번 계산되어도 최솟값은 변하지 않는다. `min(x, x) = x`이기 때문이다. 이런 성질을 **멱등성(idempotent)** 이라고 한다.

| 연산 | 멱등인가 | O(1) 쿼리 가능 |
|---|---|---|
| min, max | `min(x, x) = x` | 가능 |
| gcd | `gcd(x, x) = x` | 가능 |
| 비트 AND, OR | `x AND x = x`, `x OR x = x` | 가능 |
| 합, 곱, XOR | `x + x ≠ x` | 불가능 (겹친 부분이 두 번 더해진다) |

합은 겹치지 않게 구간을 2의 거듭제곱 조각으로 쪼개면 Sparse Table로도 O(log N)에 구할 수 있지만, 값이 고정된 배열의 구간 합이라면 누적 합 배열 하나로 O(1)에 끝난다. Sparse Table의 장점은 멱등 연산에서 나온다.

### 예제 따라가기

배열 `arr = [5, 3, 8, 6, 2, 7, 4, 9]` (0-indexed, 길이 8)로 테이블을 만들면 다음과 같다. `-`는 구간이 배열 밖으로 나가서 만들지 않는 칸이다.

| i | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| st[0] (길이 1) | 5 | 3 | 8 | 6 | 2 | 7 | 4 | 9 |
| st[1] (길이 2) | 3 | 3 | 6 | 2 | 2 | 4 | 4 | - |
| st[2] (길이 4) | 3 | 2 | 2 | 2 | 2 | - | - | - |
| st[3] (길이 8) | 2 | - | - | - | - | - | - | - |

`st[2][1]`을 확인해 보면 `min(st[1][1], st[1][3]) = min(3, 2) = 2`이고, 직접 보면 `min(arr[1..4]) = min(3, 8, 6, 2) = 2`다.

**query(0, 4)**: len = 5, k = 2 (2^2 = 4 ≤ 5 < 8)

```
인덱스:   0   1   2   3   4
값:       5   3   8   6   2
          [-- st[2][0] --]          min = 3
              [-- st[2][1] --]      min = 2
```

`min(st[2][0], st[2][1]) = min(3, 2) = 2`. 인덱스 1~3이 두 번 들어갔지만 결과는 맞다.

**query(5, 7)**: len = 3, k = 1 → `min(st[1][5], st[1][6]) = min(4, 4) = 4`. 실제로 `min(7, 4, 9) = 4`다. 인덱스 6이 양쪽 구간에 모두 들어간다.

### 구현 (Java)

```java
class SparseTable {
    final int[][] st;   // st[k][i] = min(arr[i .. i + 2^k - 1])
    final int[] lg;     // lg[len] = floor(log2(len))

    SparseTable(int[] arr) {
        int n = arr.length;
        lg = new int[n + 1];
        for (int i = 2; i <= n; i++) lg[i] = lg[i / 2] + 1;

        int K = lg[n] + 1;
        st = new int[K][n];
        st[0] = arr.clone();
        for (int k = 1; k < K; k++) {
            int half = 1 << (k - 1);
            for (int i = 0; i + (1 << k) <= n; i++) {
                st[k][i] = Math.min(st[k - 1][i], st[k - 1][i + half]);
            }
        }
    }

    // 닫힌 구간 [l, r]의 최솟값, O(1)
    int query(int l, int r) {
        int k = lg[r - l + 1];
        return Math.min(st[k][l], st[k][r - (1 << k) + 1]);
    }
}
```

`lg` 배열은 쿼리마다 log를 계산하지 않으려고 미리 만든 표다. `lg[1] = 0`, `lg[2] = 1`, `lg[3] = 1`, `lg[4] = 2`, ...처럼 `lg[i] = lg[i / 2] + 1`로 채운다. `31 - Integer.numberOfLeadingZeros(len)`도 같은 값을 정수 연산으로 준다.

| 항목 | 복잡도 |
|---|---|
| 전처리 | O(N log N) |
| 쿼리 (멱등 연산) | O(1) |
| 갱신 | 지원하지 않음 (값 하나가 바뀌면 그 값을 포함하는 모든 `st[k][i]`가 바뀐다) |
| 메모리 | O(N log N) |

<br>

Euler Tour + Sparse Table로 LCA를 O(1)에
---

두 도구를 합치면 LCA 쿼리도 O(1)로 만들 수 있다. LCA 문제를 RMQ 문제로 바꾸는 것이다.

### Euler Tour

루트에서 DFS를 하면서 **정점에 들어갈 때, 그리고 자식에서 돌아올 때마다** 현재 정점을 기록한다. 간선 하나마다 내려갈 때 한 번, 올라올 때 한 번 기록이 추가되므로 길이는 정확히 `2N - 1`이다.

예제 트리(인접 리스트에 간선을 입력한 순서대로 방문)의 결과는 다음과 같다. 역시 코드를 실행해 얻은 값이다.

| 인덱스 | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| euler | 1 | 2 | 5 | 8 | 11 | 8 | 5 | 2 | 6 | 2 | 1 | 3 | 1 | 4 | 7 | 9 | 7 | 10 | 7 | 4 | 1 |
| depth | 0 | 1 | 2 | 3 | 4 | 3 | 2 | 1 | 2 | 1 | 0 | 1 | 0 | 1 | 2 | 3 | 2 | 3 | 2 | 1 | 0 |

`first[v]`는 `v`가 처음 등장한 인덱스다.

| v | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| first | 0 | 1 | 11 | 13 | 2 | 8 | 14 | 3 | 15 | 17 | 4 |

### 왜 RMQ가 되는가

`first[u] ≤ first[v]`라고 하자. DFS가 `u`를 처음 방문한 뒤 `v`를 처음 방문하기까지 기록되는 정점을 생각해 보자.

- `u`가 `v`의 조상이면 이 구간은 `u`의 서브트리 안에서만 움직이고, 시작점이 `u` 자신이다. 가장 얕은 정점은 `u`이고, 이것이 LCA다.
- 그렇지 않으면 `u`와 `v`는 LCA의 서로 다른 자식 서브트리에 있다. DFS는 `u`가 속한 자식 서브트리를 다 돈 뒤 LCA로 돌아오고(이때 LCA가 기록된다), 경우에 따라 LCA의 다른 자식 서브트리를 몇 개 더 들른 뒤 `v`가 속한 서브트리로 내려간다. 중간에 들르는 정점은 모두 LCA의 서브트리 안에 있다. `v`의 첫 방문이 아직 남아 있으므로, DFS는 그 전에 LCA의 서브트리를 벗어나지 않는다.

어느 경우든 구간 안에 LCA가 한 번 이상 기록되고, LCA보다 얕은 정점은 기록되지 않는다.

따라서 **`euler[first[u] .. first[v]]` 중 depth가 가장 작은 정점이 LCA**다.

**LCA(11, 10)**: `first[11] = 4`, `first[10] = 17`. 구간 [4, 17]의 euler는 `11, 8, 5, 2, 6, 2, 1, 3, 1, 4, 7, 9, 7, 10`이고 depth가 가장 작은(0) 정점은 1이다.

**LCA(11, 6)**: `first[11] = 4`, `first[6] = 8`. 구간 [4, 8]은 `11, 8, 5, 2, 6`이고 depth가 가장 작은(1) 정점은 2다.

Sparse Table에는 값 대신 **정점 번호**를 저장하고, 두 정점 중 depth가 작은 쪽을 고르는 것으로 `min`을 바꾼다. "depth가 더 작은 쪽 고르기"도 멱등이므로 겹치는 두 구간 쿼리가 그대로 통한다.

### 구현 (Java)

Euler Tour도 재귀 없이 명시적 스택으로 돈다. 각 정점이 인접 리스트의 어디까지 봤는지 `next[u]`로 기억하는 방식이다.

```java
import java.util.*;

class EulerTourLCA {
    final int[] euler;   // 방문 순서대로 기록한 정점
    final int[] first;   // first[v] = euler에서 v가 처음 나온 위치
    final int[] depth;
    final int[][] st;    // st[k][i] = euler[i .. i+2^k-1] 중 depth가 가장 작은 정점
    final int[] lg;

    EulerTourLCA(List<Integer>[] adj, int n, int root) {
        euler = new int[2 * n - 1];
        first = new int[n + 1];
        depth = new int[n + 1];

        // 반복 DFS: 각 정점이 다음에 볼 인접 리스트 위치를 기억한다
        int[] next = new int[n + 1];
        int[] par = new int[n + 1];
        int[] stack = new int[n];
        int top = 0, idx = 0;
        stack[top++] = root;
        first[root] = idx;
        euler[idx++] = root;
        while (top > 0) {
            int u = stack[top - 1];
            if (next[u] < adj[u].size()) {
                int v = adj[u].get(next[u]++);
                if (v == par[u]) continue;
                par[v] = u;
                depth[v] = depth[u] + 1;
                first[v] = idx;
                euler[idx++] = v;
                stack[top++] = v;
            } else {
                top--;
                if (top > 0) euler[idx++] = stack[top - 1]; // 부모로 복귀
            }
        }

        int m = euler.length;
        lg = new int[m + 1];
        for (int i = 2; i <= m; i++) lg[i] = lg[i / 2] + 1;
        st = new int[lg[m] + 1][m];
        st[0] = euler.clone();
        for (int k = 1; k < st.length; k++) {
            int half = 1 << (k - 1);
            for (int i = 0; i + (1 << k) <= m; i++) {
                st[k][i] = shallower(st[k - 1][i], st[k - 1][i + half]);
            }
        }
    }

    private int shallower(int a, int b) {
        return depth[a] <= depth[b] ? a : b;
    }

    int lca(int a, int b) {
        int l = first[a], r = first[b];
        if (l > r) { int t = l; l = r; r = t; }
        int k = lg[r - l + 1];
        return shallower(st[k][l], st[k][r - (1 << k) + 1]);
    }
}
```

`par[root]`는 0이고 0은 실제 정점이 아니므로, 루트에서 `v == par[u]` 검사에 걸리는 정점은 없다. 앞의 `BinaryLiftingLCA`가 만든 `adj`를 그대로 넘겨 `new EulerTourLCA(t.adj, 11, 1)`처럼 쓸 수 있다.

전처리는 O(N log N), 쿼리는 O(1)이다. 대신 배열 길이가 `2N - 1`이므로 Sparse Table이 Binary Lifting 테이블보다 약 두 배 크다.

<br>

비교: 세그먼트 트리 vs Sparse Table vs Binary Lifting
---

| | 세그먼트 트리 (RMQ) | Sparse Table (RMQ) | Binary Lifting (LCA) | Euler Tour + Sparse Table (LCA) |
|---|---|---|---|---|
| 전처리 | O(N) | O(N log N) | O(N log N) | O(N log N) |
| 쿼리 | O(log N) | O(1) (멱등 연산) | O(log N) | O(1) |
| 값/구조 갱신 | O(log N) | 불가 (재구축) | 리프 추가는 O(log N), 그 외는 재구축 | 불가 (재구축) |
| 메모리 | O(N) (배열 4N이면 충분) | O(N log N) | O(N log N) | O(N log N), 배열 길이 2N - 1 기준 |
| 지원 연산 | 결합법칙만 있으면 됨 (합, 최솟값, ...) | 멱등 연산 (min, max, gcd, ...) | k번째 조상, 경로 집계로 확장 쉬움 | LCA만 |
| 이럴 때 | 값이 바뀐다 | 배열이 고정이고 쿼리가 매우 많다 | LCA + k번째 조상이나 경로 최댓값이 함께 필요하다 | 트리가 고정이고 LCA 쿼리만 매우 많다 |

Binary Lifting에서 "리프 추가는 O(log N)"인 이유는, 새 리프 `v`의 `parent[k][v]`는 이미 존재하는 조상들의 행만 참조하므로 `k = 0`부터 차례로 채우면 되기 때문이다. 기존 정점의 테이블은 바뀌지 않는다.

Binary Lifting이 경로 집계로 확장되는 방식도 같은 점화식을 따른다. 예를 들어 `maxEdge[k][v]`를 "v에서 2^k칸 올라가는 동안 만나는 간선 가중치의 최댓값"으로 두면 `maxEdge[k][v] = max(maxEdge[k-1][v], maxEdge[k-1][parent[k-1][v]])`이고, LCA 쿼리에서 점프할 때마다 이 값을 함께 모으면 된다.

<br>

자주 하는 실수
---

### 1. LOG를 하나 작게 잡는다

깊이 맞추기는 깊이 차이 `diff`의 모든 켜진 비트를 처리해야 한다. 최대 `diff`는 N - 1이다. 아래처럼 정점 11개 중 2만 옆에 붙어 있고 나머지가 사슬로 이어진 트리를 보자.

```
      1               depth 0
     / \
    2   3             depth 1
        |
        4             depth 2
        |
       ...
        |
        11            depth 9
```

LOG를 `floor(log2 11) = 3`으로 잡으면 k = 0, 1, 2 행만 있다. `LCA(2, 11)`을 구하면 다음과 같이 진행된다.

| 단계 | 상태 | 판단 |
|---|---|---|
| 시작 | a = 11 (depth 9), b = 2 (depth 1) | diff = 8 = 이진수 `1000` |
| 깊이 맞추기 | 켜진 비트는 k = 3뿐인데 그 행이 없다 | a = 11에 그대로 머문다 |
| k = 2 | parent[2][11] = 7, parent[2][2] = 0 | 다름 → a = 7, b = 0 |
| k = 1 | parent[1][7] = 5, parent[1][0] = 0 | 다름 → a = 5, b = 0 |
| k = 0 | parent[0][5] = 4, parent[0][0] = 0 | 다름 → a = 4, b = 0 |
| 결과 | parent[0][4] = **3** | 정답은 1인데 3을 반환 |

깊이가 맞지 않은 채 2단계로 넘어가서, `b`는 센티널 0으로 빠지고 `a`만 엉뚱한 곳까지 올라간다. LOG = 3과 LOG = 4로 각각 실행해 보면 3과 1이 나온다. 에러 없이 틀린 답만 나오므로 찾기 어려운 버그다.

본문 코드처럼 `while ((1 << log) <= n) log++`로 2^LOG > N을 보장하거나, 넉넉하게 고정값(N ≤ 10만이면 17 이상)을 쓴다.

### 2. Sparse Table의 log 표와 루프 경계

- `lg[1] = 0`이어야 한다. `lg[0]`은 쓰지 않는다(길이 0인 구간은 없다).
- 빌드 루프 조건은 `i + (1 << k) <= n`이다. `<`로 쓰면 배열 끝에 딱 맞는 마지막 구간이 빠지고, 그 구간을 쓰는 쿼리(예: `query(4, 7)`이 쓰는 `st[2][4]`)가 0으로 남은 칸을 읽어 틀린 답을 낸다.
- 쿼리의 오른쪽 구간 시작은 `r - (1 << k) + 1`이다. `+ 1`을 빼먹으면 한 칸 왼쪽으로 밀린다.
- `Math.log(len) / Math.log(2)`처럼 부동소수점으로 log를 구하는 방식은 피한다. 이 글을 쓰면서 OpenJDK 17에서 1부터 `Integer.MAX_VALUE`까지 전부 확인했을 때는 `(int)` 변환 결과가 모두 맞았다. 하지만 이것은 한 환경에서 관찰한 결과일 뿐 언어가 보장하는 성질은 아니다. 정수 표(`lg[]`)나 `Integer.numberOfLeadingZeros`로 충분한데 굳이 부동소수점에 기댈 이유가 없다.

### 3. 일자 트리에서 재귀 DFS가 터진다

깊이를 재귀 DFS로 채우면 재귀 깊이가 트리 높이와 같다. 정점 10만 개가 일자로 이어진 트리에서 간단한 재귀 DFS를 돌려 보면, 이 글을 작성한 환경(OpenJDK 17, 기본 스레드 스택)에서 `StackOverflowError`가 났다. 같은 코드가 정점 1만 개에서는 통과했다. 정확한 한계는 JVM, 스택 크기 옵션, 메서드 프레임 크기에 따라 달라지므로 "몇 개까지 괜찮다"고 기대지 않는 편이 낫다.

해결책은 두 가지다.

- 본문처럼 **BFS** 나 **명시적 스택을 쓰는 반복 DFS** 로 바꾼다.
- 꼭 재귀를 써야 하면 `new Thread(null, runnable, "main", 1 << 26).start()`처럼 스택을 크게 잡은 스레드에서 실행한다. 다만 채점 환경마다 허용 여부가 다를 수 있다.

### 4. 1-indexed와 0-indexed를 섞는다

본문 코드는 정점이 1..N이고 0을 "조상 없음" 센티널로 쓴다. 문제에서 정점이 0..N-1로 주어지는데 이 코드를 그대로 쓰면, 0번 정점이 센티널과 구분되지 않는다. 루트를 넘어 뛴 정점이 "0번 정점"으로 오인되고, 2단계의 `parent[k][a] != parent[k][b]` 비교가 깨진다.

선택지는 셋이다.

- 입력을 받을 때 모든 정점 번호에 1을 더해 1-indexed로 바꾼다. 가장 간단하다.
- 센티널을 -1로 바꾸고, 점프 전에 `-1`인지 검사한다.
- 루트의 부모를 루트 자신으로 둔다(`parent[0][root] = root`). 그러면 루트를 넘어 뛰어도 루트에 머물고, 2단계에서 두 정점이 루트에 도착하면 "같음"으로 판정되어 점프하지 않는다. 센티널이 필요 없다.

Sparse Table 쪽은 반대로 보통 0-indexed 배열을 쓴다. 한 프로그램에서 둘을 같이 쓸 때는 트리 정점 번호와 배열 인덱스를 따로 관리한다(Euler Tour의 `first[v]`가 그 연결고리다).

### 5. 2단계에서 "같으면 뛴다"로 뒤집는다

조건을 `parent[k][a] == parent[k][b]`일 때 뛰도록 쓰면, 첫 점프에서 LCA보다 위의 공통 조상(심하면 센티널 0)으로 올라가 버린다. 규칙은 **"다를 때만 뛴다, 마지막에 부모 한 칸"** 이다.

<br>

연습 문제 유형
---

| 유형 | 핵심 | 문제 예시 |
|---|---|---|
| LCA 기본 | 쿼리 수가 적으면 순진한 방법, 많으면 Binary Lifting | 백준 11437 LCA, 백준 11438 LCA 2, LeetCode 236 |
| 두 정점 사이 거리 | `dist[u] + dist[v] - 2 × dist[LCA]` | 백준 1761 정점들의 거리 |
| 경로 위 최솟값/최댓값 | Binary Lifting 테이블에 간선 최솟값/최댓값을 함께 저장 | 백준 3176 도로 네트워크 |
| k번째 조상, 경로의 k번째 정점 | 깊이 맞추기와 같은 비트 점프 | LeetCode 1483, 백준 13511 트리와 쿼리 2 |
| 함수 합성 반복 | 트리가 아니어도 "다음 칸" 함수가 있으면 2^k 점프 테이블이 성립 | 백준 17435 합성함수와 쿼리 |
| 정적 배열 RMQ | 갱신이 없으면 Sparse Table, 있으면 세그먼트 트리 | 백준 10868 최솟값 |

백준 17435는 트리 문제가 아니지만 `f^(2^k)(x) = f^(2^(k-1))(f^(2^(k-1))(x))`라는 같은 점화식으로 풀린다. Binary Lifting이 "트리 기법"이라기보다 "반복 적용을 2의 거듭제곱으로 쪼개는 기법"이라는 점을 보여 주는 문제다.

<br>

정리
---

- **LCA**는 두 정점의 가장 깊은 공통 조상이다. 거리, 경로 집계, 조상 판별의 기반이 된다.
- 한 칸씩 올라가는 방법은 쿼리당 O(N)이다. **Binary Lifting**은 `parent[k][v] = parent[k-1][parent[k-1][v]]` 테이블로 2^k칸씩 뛰어 쿼리를 O(log N)에 처리한다.
- Binary Lifting 쿼리는 두 단계다. 깊이 차이의 켜진 비트만큼 뛰어 깊이를 맞추고, 큰 k부터 **조상이 다를 때만** 함께 뛴 뒤 부모 한 칸이 답이다.
- **Sparse Table**은 `st[k][i] = min(st[k-1][i], st[k-1][i + 2^(k-1)])`로 길이 2^k 구간의 답을 미리 만들고, 겹치는 두 구간으로 O(1) 쿼리를 한다. 겹쳐도 되는 이유는 min, max, gcd 같은 연산이 **멱등**이기 때문이다. 갱신은 지원하지 않는다.
- **Euler Tour + Sparse Table**은 LCA를 "구간에서 depth가 가장 작은 정점 찾기"로 바꿔 쿼리를 O(1)로 만든다.
- 값이 바뀌면 세그먼트 트리, 고정된 배열에 쿼리가 많으면 Sparse Table, LCA와 함께 k번째 조상이나 경로 집계가 필요하면 Binary Lifting을 고른다.
- 구현할 때는 LOG 크기, `lg[]` 경계, 일자 트리의 재귀 깊이, 정점 번호와 센티널의 충돌을 먼저 점검한다.

<br>

References
---

- [Wikipedia - Lowest common ancestor](https://en.wikipedia.org/wiki/Lowest_common_ancestor)
- [Wikipedia - Range minimum query](https://en.wikipedia.org/wiki/Range_minimum_query)
- [CP-Algorithms - Lowest Common Ancestor - Binary Lifting](https://cp-algorithms.com/graph/lca_binary_lifting.html)
- [CP-Algorithms - Sparse Table](https://cp-algorithms.com/data_structures/sparse-table.html)

---

## 관련 포스트

- [세그먼트 트리 — 구간 쿼리를 위한 트리 자료구조](/2023/06/19/Segment-tree/)
- [Trie 자료구조 — 원리와 구현](/2026/04/01/trie/)
