<div align="center">

<img src="icon.svg" width="96" alt="下载进度条" />

# 下载进度条 · Download Meter

**DeepSeek Harness 对话流里的 Claude 风格下载进度条 —— 真实字节数，紧贴「思考中」上方。**

[![version](https://img.shields.io/badge/version-1.2.0-d97757)](package.json)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![platform](https://img.shields.io/badge/platform-web-blue)](#环境要求)
[![tests](https://img.shields.io/badge/tests-passing-brightgreen)](#开发)

[English](README.md) · [简体中文](README.zh.md)

</div>

---

```
  ✓  正在下载  model.safetensors                       62%
     ██████████████████████░░░░░░░░░░░
     12.4 MB / 19.9 MB

  ●  思考中…                                      （下一行）
```

任务用 `curl`、`wget`、`git clone`、`pnpm add`、`docker pull` 下载东西时，一条细长的琥珀色进度条会出现在**「思考中」指示行的正上方**，跟随真正写盘的字节数前进；结束后显示 `✓` 或 `×`，并停留十秒。

## 特性

- **真实进度** —— Host 半每 250 ms `statSync` 一次 `curl`/`wget` 正在写的文件，并探测总大小（`HEAD` → 带范围 `GET` → 普通 `GET` 读完头就取消）。显示真实百分比与 `已下载 / 总计`，不编造数字。
- **Claude 风格外观** —— 细圆角轨道、暖陶土色扫光、柔和光晕、成功/失败图标；装了 Claude 风格皮肤时跟随其自定义强调色，否则使用宿主明暗主题 token。
- **不受主题影响的位置** —— 进度条是插在 `[data-chat-running]` 旁边的普通 DOM 节点，而不是对话行，任何皮肤都无法把它当未知行类型过滤掉。
- **空闲零开销** —— 页面只挂起一个长轮询请求，不创建任何定时器；新下载约 40 ms 内唤醒。
- **不虚报成功** —— 调用结束不等于成功：工具结果是错误、被拒绝或被中止时显示 `×`。
- **零配置** —— 装上即用；同一时刻只有一条，新的下载会接管。

## 支持的命令

| 类别 | 示例 | 进度表现 |
| --- | --- | --- |
| Shell 下载 | `curl -o file URL`、`wget -O file URL`、`aria2c`、`axel`、`yt-dlp`、`youtube-dl` | 真实百分比 + 字节 |
| 仓库 | `git clone`、`git pull`、`git fetch`、`gh repo clone`、`gh release download` | 扫光 |
| 依赖安装 | `npm`/`pnpm`/`yarn`/`bun install\|add`、`pip install`、`uv`、`poetry`、`brew`、`port`、`conda`、`mamba`、`cargo`、`gem`、`go install\|get`、`npx … install` | 扫光 |
| 镜像与模型 | `docker pull`、`podman pull`、`ollama pull`、`hf download`、`huggingface-cli download` | 扫光 |

`web_fetch` 刻意不算：网页读取不是下载，否则进度条会一直闪。

## 安装

需要支持客户端 bundle 的 DeepSeek Harness 构建（`dsh.bundle` + `dsh.client`），已在 **0.2.2-rc.5（桌面端）** 验证。

1. 在 DSH 里从本目录安装：

   ```text
   plugin_manager install_bundle target="/绝对路径/dsh-download-meter"
   ```

   或在 **Plugins → Add plugin** 里选择该目录。

2. 刷新一次窗口（`⌘R`），客户端半才会加载。

bundle 是链接安装而非拷贝：改客户端代码刷新页面即可生效；改 Host 半则需要在 **Plugins** 里停用再启用一次。

## 使用

直接让 agent 下载即可：

> 下载 https://proof.ovh.net/files/10Mb.dat 到 `~/Downloads/demo.bin`

进度条会出现在「思考中」上方，跟随字节数前进，结束后 `✓` 停留约十秒。

## 工作原理

```
Host 半（dsh-download-meter/index.js）
  session/event ──▶ bash tool/call ──▶ parseDownloadCommand()
                                    └─ 每 250ms statSync(file)
                                    └─ probeTotal(url)：HEAD → Range: bytes=0-0 → GET（读头即取消）
  HTTP GET /dsh-download-meter/progress
        ?wait=1   → 无下载时挂起响应，直到下载开始（25s 超时）
        ?call=ID  → 当前字节 / 总大小 / done / failed

客户端半（dsh-download-meter/client.js）
  一个挂起的 ?wait=1 ──▶ 下载开始即唤醒 ──▶ 每 0.5s 轮询 ?call=ID
                                        └─ 在 [data-chat-running] 前绘制进度条
```

Host 半只测量该会话自己正在下载的文件，数据仅存在内存里、随调用结束回收；不写盘，也不把任何数据发到机器外。

## 限制

- 识别是命令行启发式：冷门下载器、藏在脚本里的下载、或重定向的传输可能识别不到。
- 字节进度需要落盘文件且服务器给出大小；写 stdout、无 `content-length` 的 chunked 响应，以及 `git`/`npm`/`docker` 传输保持扫光。
- 以 `run_in_background` 启动的后台任务，在工具调用返回后不再跟踪。
- 同一时刻只有一条进度条，并发下载由最新一条接管。
- 下载进行中刷新页面，会在下一次进度轮询时重新出现。

## 开发

```
dsh-download-meter/
├── index.js          Host 半：事件监听、文件采样、大小探测、HTTP 端点
├── client.js         客户端半：长轮询监听与 DOM 进度条（无 React）
├── locale/{en,zh}.json  插件管理页元数据
├── icon.svg
├── test/
│   ├── detect.test.mjs   命令识别与文案格式化
│   ├── flow.test.mjs     客户端状态机（假 DOM + 假时钟）
│   └── host.test.mjs     挂起/唤醒/超时/?call= 查询
└── README.md / README.zh.md / LICENSE
```

```sh
npm test        # 三个测试套件，无第三方依赖
```

## 许可证

[MIT](LICENSE) © 2026 Download Meter contributors。