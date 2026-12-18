// lc_helper.h —— 由 LeetCode CN Helper 插件生成，用于本地运行带 main 的样例测试。
// 提供：ListNode / TreeNode 定义、LeetCode 格式输入解析 lc::parse<T>()、
//       结果序列化 lc::toString()、样例对比 lc::check() / lc::report()、lc::summary()。
#pragma once
#include <algorithm>
#include <array>
#include <bitset>
#include <climits>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <deque>
#include <functional>
#include <iomanip>
#include <iostream>
#include <list>
#include <map>
#include <memory>
#include <numeric>
#include <queue>
#include <random>
#include <set>
#include <sstream>
#include <stack>
#include <stdexcept>
#include <string>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>
using namespace std;

#ifndef LC_HELPER_NO_NODES
struct ListNode {
    int val;
    ListNode *next;
    ListNode() : val(0), next(nullptr) {}
    ListNode(int x) : val(x), next(nullptr) {}
    ListNode(int x, ListNode *next) : val(x), next(next) {}
};

struct TreeNode {
    int val;
    TreeNode *left;
    TreeNode *right;
    TreeNode() : val(0), left(nullptr), right(nullptr) {}
    TreeNode(int x) : val(x), left(nullptr), right(nullptr) {}
    TreeNode(int x, TreeNode *left, TreeNode *right) : val(x), left(left), right(right) {}
};
#endif

namespace lc {

// ---------------------------------------------------------------- 解析
struct Reader {
    const string &s;
    size_t i = 0;
    explicit Reader(const string &str) : s(str) {}
    void ws() {
        while (i < s.size() && isspace((unsigned char)s[i])) ++i;
    }
    bool peek(char c) {
        ws();
        return i < s.size() && s[i] == c;
    }
    [[noreturn]] void fail(const string &msg) {
        throw runtime_error("lc::parse " + msg + " at pos " + to_string(i) + " in: " + s.substr(0, 200));
    }
    void expect(char c) {
        ws();
        if (i >= s.size() || s[i] != c) fail(string("expect '") + c + "'");
        ++i;
    }
    bool isNull() {
        ws();
        if (s.compare(i, 4, "null") == 0) {
            i += 4;
            return true;
        }
        return false;
    }
    string token() {
        ws();
        size_t j = i;
        while (i < s.size() && (isalnum((unsigned char)s[i]) || s[i] == '-' || s[i] == '+' || s[i] == '.')) ++i;
        if (i == j) fail("expect value");
        return s.substr(j, i - j);
    }
    static void utf8(string &out, unsigned cp) {
        if (cp < 0x80) out += (char)cp;
        else if (cp < 0x800) { out += (char)(0xC0 | (cp >> 6)); out += (char)(0x80 | (cp & 0x3F)); }
        else { out += (char)(0xE0 | (cp >> 12)); out += (char)(0x80 | ((cp >> 6) & 0x3F)); out += (char)(0x80 | (cp & 0x3F)); }
    }
    string str() {
        expect('"');
        string r;
        while (i < s.size() && s[i] != '"') {
            if (s[i] == '\\' && i + 1 < s.size()) {
                char c = s[++i];
                switch (c) {
                    case 'n': r += '\n'; break;
                    case 't': r += '\t'; break;
                    case 'r': r += '\r'; break;
                    case 'b': r += '\b'; break;
                    case 'f': r += '\f'; break;
                    case 'u': {
                        unsigned cp = (unsigned)stoul(s.substr(i + 1, 4), nullptr, 16);
                        utf8(r, cp);
                        i += 4;
                        break;
                    }
                    default: r += c;
                }
                ++i;
            } else {
                r += s[i++];
            }
        }
        expect('"');
        return r;
    }
};

inline void read(Reader &r, int &x) { x = stoi(r.token()); }
inline void read(Reader &r, long &x) { x = stol(r.token()); }
inline void read(Reader &r, long long &x) { x = stoll(r.token()); }
inline void read(Reader &r, unsigned &x) { x = (unsigned)stoul(r.token()); }
inline void read(Reader &r, unsigned long long &x) { x = stoull(r.token()); }
inline void read(Reader &r, double &x) { x = stod(r.token()); }
inline void read(Reader &r, float &x) { x = stof(r.token()); }
inline void read(Reader &r, bool &x) { x = r.token() == "true"; }
inline void read(Reader &r, string &x) { x = r.str(); }
inline void read(Reader &r, char &x) {
    if (r.peek('"')) {
        string t = r.str();
        x = t.empty() ? '\0' : t[0];
    } else {
        string t = r.token();
        x = t.empty() ? '\0' : t[0];
    }
}

#ifndef LC_HELPER_NO_NODES
inline void read(Reader &r, ListNode *&head) {
    ListNode dummy;
    ListNode *p = &dummy;
    r.expect('[');
    if (!r.peek(']')) {
        while (true) {
            int v = stoi(r.token());
            p->next = new ListNode(v);
            p = p->next;
            if (r.peek(',')) { r.expect(','); continue; }
            break;
        }
    }
    r.expect(']');
    head = dummy.next;
}

inline void read(Reader &r, TreeNode *&root) {
    vector<TreeNode *> nodes;
    r.expect('[');
    if (!r.peek(']')) {
        while (true) {
            if (r.isNull()) nodes.push_back(nullptr);
            else nodes.push_back(new TreeNode(stoi(r.token())));
            if (r.peek(',')) { r.expect(','); continue; }
            break;
        }
    }
    r.expect(']');
    root = nodes.empty() ? nullptr : nodes[0];
    size_t idx = 1;
    queue<TreeNode *> q;
    if (root) q.push(root);
    while (!q.empty() && idx < nodes.size()) {
        TreeNode *n = q.front();
        q.pop();
        if (idx < nodes.size()) { n->left = nodes[idx++]; if (n->left) q.push(n->left); }
        if (idx < nodes.size()) { n->right = nodes[idx++]; if (n->right) q.push(n->right); }
    }
}
#endif

template <class T>
void read(Reader &r, vector<T> &v) {
    v.clear();
    r.expect('[');
    if (r.peek(']')) { r.expect(']'); return; }
    while (true) {
        T x{};
        read(r, x);
        v.push_back(x);
        if (r.peek(',')) { r.expect(','); continue; }
        r.expect(']');
        break;
    }
}

/** 把 LeetCode 格式的字符串解析成指定类型，如 lc::parse<vector<vector<int>>>("[[1,2],[3]]") */
template <class T>
T parse(const string &s) {
    Reader r(s);
    T x{};
    read(r, x);
    return x;
}

// ---------------------------------------------------------------- 序列化
inline string toString(int x) { return to_string(x); }
inline string toString(long x) { return to_string(x); }
inline string toString(long long x) { return to_string(x); }
inline string toString(unsigned x) { return to_string(x); }
inline string toString(unsigned long x) { return to_string(x); }
inline string toString(unsigned long long x) { return to_string(x); }
inline string toString(double x) {
    ostringstream o;
    o << fixed << setprecision(5) << x;
    return o.str();
}
inline string toString(float x) { return toString((double)x); }
inline string toString(bool x) { return x ? "true" : "false"; }
inline string toString(const string &x) {
    string r = "\"";
    for (char c : x) {
        if (c == '"' || c == '\\') { r += '\\'; r += c; }
        else if (c == '\n') r += "\\n";
        else r += c;
    }
    return r + "\"";
}
inline string toString(const char *x) { return toString(string(x)); }
inline string toString(char x) { return toString(string(1, x)); }

#ifndef LC_HELPER_NO_NODES
inline string toString(ListNode *head) {
    string r = "[";
    int guard = 0;
    for (ListNode *p = head; p; p = p->next) {
        if (p != head) r += ",";
        r += to_string(p->val);
        if (++guard > 100000) { r += ",...(cycle?)"; break; }
    }
    return r + "]";
}

inline string toString(TreeNode *root) {
    vector<string> out;
    queue<TreeNode *> q;
    q.push(root);
    while (!q.empty()) {
        TreeNode *n = q.front();
        q.pop();
        if (!n) { out.push_back("null"); continue; }
        out.push_back(to_string(n->val));
        q.push(n->left);
        q.push(n->right);
    }
    while (!out.empty() && out.back() == "null") out.pop_back();
    string r = "[";
    for (size_t i = 0; i < out.size(); ++i) r += (i ? "," : "") + out[i];
    return r + "]";
}
#endif

template <class T>
string toString(const vector<T> &v) {
    string r = "[";
    for (size_t i = 0; i < v.size(); ++i) {
        if (i) r += ",";
        r += toString(static_cast<T>(v[i]));
    }
    return r + "]";
}

template <class A, class B>
string toString(const pair<A, B> &p) {
    return "[" + toString(p.first) + "," + toString(p.second) + "]";
}

inline string join(const vector<string> &parts) {
    string r = "[";
    for (size_t i = 0; i < parts.size(); ++i) r += (i ? "," : "") + parts[i];
    return r + "]";
}

// ---------------------------------------------------------------- 对比
inline string normalize(const string &s) {
    string r;
    bool inStr = false;
    for (size_t i = 0; i < s.size(); ++i) {
        char c = s[i];
        if (c == '"' && (i == 0 || s[i - 1] != '\\')) inStr = !inStr;
        if (!inStr && isspace((unsigned char)c)) continue;
        r += c;
    }
    return r;
}

inline vector<string> tokens(const string &s) {
    vector<string> t;
    string cur;
    bool inStr = false;
    for (size_t i = 0; i < s.size(); ++i) {
        char c = s[i];
        if (c == '"' && (i == 0 || s[i - 1] != '\\')) inStr = !inStr;
        if (!inStr && (c == '[' || c == ']' || c == ',')) {
            if (!cur.empty()) t.push_back(cur);
            t.push_back(string(1, c));
            cur.clear();
        } else {
            cur += c;
        }
    }
    if (!cur.empty()) t.push_back(cur);
    return t;
}

inline bool isNumber(const string &s, double &v) {
    if (s.empty()) return false;
    char *end = nullptr;
    v = strtod(s.c_str(), &end);
    return end && *end == '\0';
}

/** 宽松比较：忽略空白，浮点数允许 1e-5 误差 */
inline bool same(const string &got, const string &expected) {
    string a = normalize(got), b = normalize(expected);
    if (a == b) return true;
    vector<string> ta = tokens(a), tb = tokens(b);
    if (ta.size() != tb.size()) return false;
    for (size_t i = 0; i < ta.size(); ++i) {
        if (ta[i] == tb[i]) continue;
        double x, y;
        if (isNumber(ta[i], x) && isNumber(tb[i], y) && fabs(x - y) <= 1e-5 * max(1.0, fabs(y))) continue;
        return false;
    }
    return true;
}

inline int &passedCount() { static int v = 0; return v; }
inline int &totalCount() { static int v = 0; return v; }
inline int &unknownCount() { static int v = 0; return v; }

inline void report(const string &name, const string &got, const string &expected) {
    const bool color = true;
    const char *G = color ? "\033[32m" : "", *R = color ? "\033[31m" : "", *Y = color ? "\033[33m" : "", *N = color ? "\033[0m" : "";
    ++totalCount();
    if (expected.empty()) {
        ++unknownCount();
        cout << Y << "[ ?? ] " << N << name << "\n  输出: " << got << endl;
        return;
    }
    if (same(got, expected)) {
        ++passedCount();
        cout << G << "[ OK ] " << N << name << "  " << got << endl;
    } else {
        cout << R << "[FAIL] " << N << name << "\n  输出: " << got << "\n  预期: " << expected << endl;
    }
}

template <class T>
void check(const string &name, const T &got, const string &expected) {
    report(name, toString(got), expected);
}

inline int summary() {
    int known = totalCount() - unknownCount();
    cout << "\n通过 " << passedCount() << " / " << known;
    if (unknownCount()) cout << "（另有 " << unknownCount() << " 个用例无预期输出）";
    cout << endl;
    return passedCount() == known ? 0 : 1;
}

}  // namespace lc

// 兼容原有 helper.h 的快捷函数（调试打印与一维/二维数组解析）
inline vector<int> parse1D(const string &s) { return lc::parse<vector<int>>(s); }
inline vector<vector<int>> parse2D(const string &s) { return lc::parse<vector<vector<int>>>(s); }

template <class T>
inline void print1D(const vector<T> &vec) {
    for (const auto &v : vec) cout << " " << v;
    cout << endl;
}

template <class T>
inline void print2D(const vector<vector<T>> &vec) {
    for (const auto &v : vec) print1D(v);
    cout << endl;
}
