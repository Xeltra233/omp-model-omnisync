# omp-model-omnisync

在一个 OMP 窗口用 `/model` 选择当前模型，其他加载了插件、共用同一 profile 的 TUI 和 RPC 主会话也会切换。已在 Windows 的 OMP 19.2.1 上通过 RPC 验证。

## 安装与升级

需要 OMP 19.2.1 及 Git（安装 GitHub 来源插件时使用）。

安装：
```sh
omp plugin install github:Xeltra233/omp-model-omnisync
```

升级已安装版本：
```sh
omp plugin upgrade omp-model-omnisync
```

安装或升级后，重启要使用该插件的 OMP 会话。

卸载：
```sh
omp plugin uninstall omp-model-omnisync
```

## 使用

本地开发：在插件目录执行 `omp plugin link .`，然后重启会话。临时试用：在两个终端中分别运行 `omp -e ./index.ts`，不必安装。

- 在窗口 A 通过 `/model` 设置 `default`，或执行 `/model 供应商/模型ID`。窗口 B 空闲后切换。要临时只改 A，用 `/switch`。
- 功能角色、子代理模型覆盖、回退链仍由 OMP 读取共享配置。它们用于后续调用，不中断已运行的子代理。`/settings` → Model → Model Role Storage 默认为 `global`；`project` 只控制角色保存位置，不控制回退链。
- 当前模型和配置分开处理。插件会跨项目同步当前模型，不改各项目的 `.omp/config.yml`。项目、命令行和运行时的配置覆盖仍由 OMP 处理。插件不单独同步思考级别。

## 同步规则

[扩展入口](index.ts) 每 350 毫秒检查一次当前分支的新记录。它识别 `default` 角色的模型选择，排除带临时、预切换和回退标记的记录；无法区分同样写入 `default` 的其他扩展操作。接收端只在当前角色为 `default` 且会话空闲时应用选择，避免覆盖 `slow`、`smol` 等具名角色。找不到精确模型或应用失败时会提示并保留原模型；选择会保持待处理，新模型目录可用后重试，不用相似名称替代。

profile 的 agent 目录下会生成 `model-omnisync.db`。它只保留最新模型选择器和修订号，不保存聊天内容或密钥。并发变更以最后写入的选择为准；正在生成的会话等空闲后读取最新选择。新会话不回放旧广播；切换或启动恢复已有对话时，会在它成为运行中会话后应用最新选择。插件不扫描或预先改写冷会话文件；恢复后切换模型由 OMP 正常记录到当前活动会话。
