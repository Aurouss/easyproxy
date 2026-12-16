# easyProxy

Linux 无图形界面（headless / tty / SSH）下的 mihomo 代理控制面：**TUI + CLI**，接管订阅、节点、规则、内核与 systemd 服务。

- 用户手册：`docs/用户手册.md`
- 版本说明：`docs/发布说明.md`

## 平台支持

| 平台 | 状态 |
|---|---|
| Linux | 当前版本支持（`package.json` 声明 `"os": ["linux"]`） |
| Windows | 规划中 |
| Android | 规划中 |

> 跨平台说明：`src/core/` 为平台无关逻辑；Linux 专用实现（systemd 托管、内核资产选择、路径约定）集中在 `src/core/service.ts`、`src/core/kernel.ts`、`src/core/paths.ts`，后续新增 Windows / Android 时可平行扩展平台适配层，不影响 `core`。

## 安装（Linux）

> 需要 **Node.js ≥ 20**（推荐 22）和 npm。

```bash
node -v    # 需 >= v20
```

### 环境依赖

| 依赖 | 用途 | 安装 |
|---|---|---|
| Node.js ≥ 20 + npm | 运行 `easyeproxy` | 系统包管理器 / nvm |
| mihomo 内核二进制 | 实际代理内核 | 仓库内置 `vendor/kernel/mihomo`（v1.19.33），安装后自动适配；也可 `easyeproxy kernel update` 升级，或复用系统已有 mihomo |
| systemd | 服务托管（可选） | 系统自带（headless 默认 `multi-user.target`） |
| `ss`（iproute2） | 端口冲突检测（可选） | 系统自带 |

### 步骤

```bash
# 1. 进入项目目录
cd easyproxy

# 2. 安装依赖（NODE_ENV=production 环境下需显式带 dev 依赖，否则 build 报 tsc: not found）
npm install --include=dev

# 3. 编译到 dist/（bin: easyeproxy -> dist/cli.js）
npm run build

# 4. 注册全局命令（二选一）
npm link               # 推荐：本地软链，便于改代码即生效
npm install -g .       # 或全局硬装

# 5. 验证
easyeproxy --version
easyeproxy --help
```

> 不想装全局：直接用 `node dist/cli.js <command>`，或开发期 `npx tsx src/cli.ts <command>`。

### 首次启动

```bash
# 只想看界面（不装服务、不碰 /etc）：连本机已有内核即可
easyeproxy status          # 看是否连上 mihomo 控制接口
easyeproxy tui             # 全屏 TUI

# 要接管 systemd 服务（headless，需 root）：
easyeproxy service ports -p 7897      # 1) 确认端口未被其他内核占用
easyeproxy config validate            # 2) 合并 + mihomo -t 校验
sudo easyeproxy config apply          # 3) 写 /etc/mihomo/config.yaml（保留 .bak）+ 热重载
sudo systemctl start mihomo           # 4) 启动服务（服务名：mihomo）
easyeproxy status                     # 5) 应显示已连接 + 服务 active
```

> 注意两者名字不同：
> - **命令名**：`easyeproxy`（`package.json` 的 `bin.easyeproxy`，拼写为 `e-a-s-y-e-p-r-o-x-y`）
> - **服务名**：`mihomo`（`/etc/systemd/system/mihomo.service`；`--service <name>` 可覆盖，默认 `mihomo`）
>
> 若 7897 被其他内核占用，先停掉占用进程再启 `mihomo` 服务。

## 常用命令

```bash
easyeproxy profile add '<订阅URL>' --name '日常' --use   # 导入订阅
easyeproxy config validate                               # 合并 + mihomo -t 校验
sudo easyeproxy config apply                             # 写 /etc/mihomo/config.yaml（保留 .bak）+ 热重载
sudo easyeproxy service restart                          # 重启 systemd 服务
easyeproxy proxy use '<组>' '<节点>'                      # 切节点
easyeproxy kernel update                                 # 下载 + SHA256 + 安装（旧版 .bak）
easyeproxy kernel install-bundled                        # 安装仓库内置内核（vendor/kernel/mihomo）
easyeproxy schedule timer --interval 1440 --write /tmp/u # 生成订阅自动更新 systemd timer
```

所有子命令支持 `--json`；退出码 `0` 成功，非 `0` 表示失败（未连接、校验失败、端口冲突等）。

## 开发

```bash
npm run typecheck      # tsc --noEmit
npm test               # vitest（单测 + 组件测试 + 真实 mihomo 集成）
```

## 打包

- `npm pack` 产出 `easyproxy-<version>.tgz`，安装后提供 `easyeproxy` 可执行入口。
- 具体发布说明见 `docs/发布说明.md`。
