# lc_helper.py —— 由 LeetCode CN Helper 插件生成，用于本地运行带 main 的样例测试。
# 提供：ListNode / TreeNode 定义、LeetCode 格式输入解析 parse()、结果序列化 to_str()、
#       样例对比 check() / report()、summary()。
import json
import math
import sys
from typing import *  # noqa: F401,F403
from collections import *  # noqa: F401,F403
from functools import *  # noqa: F401,F403
from itertools import *  # noqa: F401,F403
from heapq import *  # noqa: F401,F403
from bisect import *  # noqa: F401,F403
from math import inf  # noqa: F401


class ListNode:
    def __init__(self, val=0, next=None):
        self.val = val
        self.next = next

    def __repr__(self):
        return to_str(self)


class TreeNode:
    def __init__(self, val=0, left=None, right=None):
        self.val = val
        self.left = left
        self.right = right

    def __repr__(self):
        return to_str(self)


def build_list(vals):
    dummy = ListNode()
    p = dummy
    for v in vals:
        p.next = ListNode(v)
        p = p.next
    return dummy.next


def build_tree(vals):
    if not vals or vals[0] is None:
        return None
    nodes = [None if v is None else TreeNode(v) for v in vals]
    root = nodes[0]
    q = deque([root])
    i = 1
    while q and i < len(nodes):
        n = q.popleft()
        if i < len(nodes):
            n.left = nodes[i]
            i += 1
            if n.left:
                q.append(n.left)
        if i < len(nodes):
            n.right = nodes[i]
            i += 1
            if n.right:
                q.append(n.right)
    return root


def _conv(v, t: str):
    t = (t or "").strip()
    if v is None:
        return None
    if t.endswith("[]"):
        return [_conv(x, t[:-2]) for x in v]
    if t.lower().startswith("list<") and t.endswith(">"):
        return [_conv(x, t[5:-1]) for x in v]
    if t == "ListNode":
        return build_list(v)
    if t == "TreeNode":
        return build_tree(v)
    if t in ("double", "float"):
        return float(v)
    return v


def parse(s: str, t: str = ""):
    """把 LeetCode 格式字符串按 metaData 类型解析，如 parse('[1,2]', 'integer[]')"""
    return _conv(json.loads(s), t)


def _ser(v):
    if isinstance(v, ListNode):
        out, seen = [], 0
        while v is not None and seen <= 100000:
            out.append(v.val)
            v = v.next
            seen += 1
        return out
    if isinstance(v, TreeNode):
        out, q = [], deque([v])
        while q:
            n = q.popleft()
            if n is None:
                out.append(None)
                continue
            out.append(n.val)
            q.append(n.left)
            q.append(n.right)
        while out and out[-1] is None:
            out.pop()
        return out
    if isinstance(v, float):
        return round(v, 5)
    if isinstance(v, (list, tuple)):
        return [_ser(x) for x in v]
    if isinstance(v, (set, frozenset)):
        return [_ser(x) for x in v]
    return v


def to_str(v) -> str:
    return json.dumps(_ser(v), ensure_ascii=False, separators=(",", ":"))


def _tokens(s: str):
    out, cur, in_str, prev = [], "", False, ""
    for c in s:
        if c == '"' and prev != "\\":
            in_str = not in_str
        if not in_str and c in "[],":
            if cur:
                out.append(cur)
            out.append(c)
            cur = ""
        elif in_str or not c.isspace():
            cur += c
        prev = c
    if cur:
        out.append(cur)
    return out


def same(got: str, expected: str) -> bool:
    a, b = _tokens(got), _tokens(expected)
    if a == b:
        return True
    if len(a) != len(b):
        return False
    for x, y in zip(a, b):
        if x == y:
            continue
        try:
            fx, fy = float(x), float(y)
        except ValueError:
            return False
        if abs(fx - fy) > 1e-5 * max(1.0, abs(fy)):
            return False
    return True


_stat = {"passed": 0, "total": 0, "unknown": 0}
_G, _R, _Y, _N = "\033[32m", "\033[31m", "\033[33m", "\033[0m"


def report(name: str, got: str, expected: str):
    _stat["total"] += 1
    if not expected:
        _stat["unknown"] += 1
        print(f"{_Y}[ ?? ]{_N} {name}\n  输出: {got}")
        return
    if same(got, expected):
        _stat["passed"] += 1
        print(f"{_G}[ OK ]{_N} {name}  {got}")
    else:
        print(f"{_R}[FAIL]{_N} {name}\n  输出: {got}\n  预期: {expected}")


def check(name: str, got, expected: str, t: str = ""):
    if got is None and t in ("ListNode", "TreeNode"):
        got = []
    report(name, to_str(got), expected)


def summary():
    known = _stat["total"] - _stat["unknown"]
    extra = f"（另有 {_stat['unknown']} 个用例无预期输出）" if _stat["unknown"] else ""
    print(f"\n通过 {_stat['passed']} / {known}{extra}")
    sys.exit(0 if _stat["passed"] == known else 1)
