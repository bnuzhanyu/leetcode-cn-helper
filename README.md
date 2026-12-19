# LeetCode Helper 0x3F (`leetcode-helper-0x3f`)

力扣中国站（leetcode.cn）刷题插件，适用于 **VS Code** 和 **Antigravity IDE**（以及其它兼容 VS Code 插件的编辑器）。

## 功能

- **浏览器登录授权**：支持通过系统默认浏览器授权登录 leetcode.cn（扫码、验证码等所有方式），或选择「粘贴 Cookie 登录」。凭据保存在编辑器的 `SecretStorage` 中。
- **全站搜题**：按题号 / 中英文标题 / slug / 直接粘贴题目链接搜索 **leetcode.cn 全站题目**（含非 0x3F 题单的经典题、LCR、面试题等），精确题号/slug 自动置顶；支持行内一键收藏、生成代码、浏览器打开。
- **收藏列表**：在侧边栏「账号」面板内直接展示 **★ 收藏列表**，支持在题单列表、搜索结果、题目预览页、代码编辑器右上角一键收藏 / 取消收藏，支持按题号添加收藏与从收藏列表随机抽题。
- **题目预览**：在编辑器内查看中文题面，一键生成代码、收藏题目、打开浏览器、查看灵神题解。
- **生成带 `main` 样例测试的代码**（C++ / Python3）：
  - 自动把题目示例的输入解析成参数、调用解法、和示例输出对比，打印 `[ OK ]` / `[FAIL]`。
  - 支持数组、多维数组、字符串、字符、布尔、浮点、`ListNode`、`TreeNode`、原地修改（void）类题目和**设计类题目**（如 LRU 缓存）。
  - 自动在同目录生成 `lc_helper.h` / `lc_helper.py`（解析、序列化、对比工具，以及 ListNode/TreeNode 定义）。
- **本地一键编译运行**：编辑器右上角 ▶ 按钮，在终端中编译并运行样例。
- **远程测试 / 提交**：直接调用 leetcode.cn 的测试与判题，结果展示在 “LeetCode CN” 输出面板；提交通过后自动标记为已通过。
- **0x3F 题单 & 难度分筛选**（数据每周自动从力扣 0x3F 原帖与 [zerotrac](https://github.com/zerotrac/leetcode_problem_rating) 同步，内置离线快照兜底）：
  - 支持按 01–12 份 **0x3F 算法题单**（滑动窗口、二分查找、单调栈、网格图、位运算、图论、动态规划、数据结构、数学、贪心、树和二叉树、字符串）按原版多级章节树浏览或按难度分分组。
  - 支持按难度分区间（预设 + 自定义）、算法标签（多选 AND/OR）、隐藏已通过 / 会员题联合筛选。
  - 在当前筛选范围内**随机抽一道未通过的题**。
  - 同步 leetcode.cn 全站 AC 状态并在题单、收藏和搜索结果中标记。
- **智能推题 & 大类进度画像**：
  - 自动统计 12 个 0x3F 算法大类的已过题数、剩余比例与各分类已过题目的分位难度（默认 75 分位）。
  - 刷题越少的大类抽中概率越高（已刷完的大类概率自动归零）；在基准难度 `[-100, +200]` 三角分布采样目标难度，再用高斯核对候选未过题按接近度加权抽题。
  - 支持在侧边栏「大类进度画像」中直接查看各分类进度、难度与抽中概率，并内置交互式参数配置面板（分位点、采样偏移、权重系数、高斯核 σ、Top-K 等均实时生效）。
  - 12 份题单采用本地持久化缓存 + 后台静默更新（Stale-While-Revalidate），画像与推题秒开。

## 安装

### 方式一：直接下载 VSIX（推荐）

前往 [Releases](https://github.com/bnuzhanyu/leetcode-cn-helper/releases) 下载最新的 `leetcode-helper-0x3f-*.vsix`：

- **VS Code**：扩展面板右上角 `…` →「从 VSIX 安装…」，或命令行执行：
  ```bash
  code --install-extension leetcode-helper-0x3f-0.6.4.vsix
  ```
- **Antigravity IDE**：扩展面板右上角 `…` →「从 VSIX 安装…」，或命令行执行：
  ```bash
  "/Applications/Antigravity IDE.app/Contents/Resources/app/bin/antigravity-ide" --install-extension leetcode-helper-0x3f-0.6.4.vsix
  ```

### 方式二：从源码构建

```bash
npm install
npm run package          # 生成 leetcode-helper-0x3f-*.vsix
```

## 使用

1. 点击左侧活动栏的 **LeetCode CN** 图标，在「账号」视图中点击 **使用默认浏览器登录**。
2. 在「0x3F 题单」中选择 0x3F 题单、难度分区间或算法标签，点击题目查看题面，点 **生成 C++ 代码** 或 **生成 Python 代码**。
3. 写完解法后点编辑器右上角：▶ 本地运行样例 / 🧪 远程测试 / ☁️ 提交 / ☆ 收藏。
4. 命令面板（`Cmd+Shift+P` / `Ctrl+Shift+P`）输入 `LeetCode CN` 可查看全部命令。

生成的 C++ 文件示例：

```cpp
// @lc app=leetcode.cn id=862 slug=shortest-subarray-with-sum-at-least-k lang=cpp
// 862. 和至少为 K 的最短子数组  [Hard | 难度分 2307 | 第 91 场周赛]
// https://leetcode.cn/problems/shortest-subarray-with-sum-at-least-k/
#include "lc_helper.h"

// @lc code=start
class Solution {
public:
    int shortestSubarray(vector<int>& nums, int k) {

    }
};
// @lc code=end

int main() {
    // 示例 1
    {
        vector<int> nums = lc::parse<vector<int>>(R"LC([1])LC");
        int k = lc::parse<int>(R"LC(1)LC");
        int result_ = Solution().shortestSubarray(nums, k);
        lc::check("示例 1", result_, R"LC(1)LC");
    }
    return lc::summary();
}
```

远程测试 / 提交只会发送 `@lc code=start` 与 `@lc code=end` 之间的代码。

## 设置

| 设置 | 说明 | 默认值 |
| --- | --- | --- |
| `lcHelper.defaultLanguage` | 默认语言：`cpp` / `python3` / `ask` | `cpp` |
| `lcHelper.outputDir` | 代码生成目录（相对工作区或绝对路径） | 工作区根目录 |
| `lcHelper.fileNamePattern` | 文件名模板，支持 `${id}` `${slug}` `${title}` | `${id}` |
| `lcHelper.cppCompiler` / `lcHelper.cppFlags` | 本地编译命令 | `g++` / `-std=c++17 -O2 -Wall` |
| `lcHelper.pythonPath` | Python 解释器 | `python3` |
| `lcHelper.ratingBucketSize` | 题单分组宽度（50 / 100 / 200） | `100` |
| `lcHelper.problemsetDataUrl` | 难度分题库数据地址（默认走自有同步源） | `https://fastly.jsdelivr.net/gh/bnuzhanyu/leetcode-cn-helper@data/problemset` |
| `lcHelper.studyPlanDataUrl` | 0x3F 算法题单目录地址（默认走自有同步源） | `https://fastly.jsdelivr.net/gh/bnuzhanyu/leetcode-cn-helper@data/studyplan` |
| `lcHelper.recommend.percentile` | 智能推题：基础难度分位点（1–99） | `75` |
| `lcHelper.recommend.lowOffset` / `highOffset` | 智能推题：目标难度向下 / 向上采样偏移 | `100` / `200` |
| `lcHelper.recommend.categorySmoothing` / `categoryExponent` | 智能推题：大类权重平滑系数 α / 衰减指数 β | `5` / `1` |
| `lcHelper.recommend.gaussianSigma` / `topK` | 智能推题：高斯核标准差 σ / 候选池 Top-K | `60` / `8` |
| `lcHelper.recommend.defaultBaseline` | 智能推题：无已过有分题时的默认基础难度 | `1400` |

## 说明

- 参数类型无法自动识别的少数题目（如图的 `Node`、交互题），会生成带 TODO 注释和样例输入的 `main`。
- 若使用 `clangd` 出现 `lc_helper.h` C++98 语法误报，可在刷题工作区根目录添加 `.clangd` 指定 `-std=c++17`。

## License

[MIT](./LICENSE)
