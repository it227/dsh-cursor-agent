# dsh-cursor-agent

这个插件让 DeepSeek Harness 使用 Cursor API Key。安装后，你可以在 **设置 → 模型** 里配置 Cursor，获取当前密钥可用的模型，并在对话中选用这些模型。

Cursor 官方接口是 Agent 接口，不是普通的聊天补全接口。插件会把任务交给本机的 Cursor Agent 执行。Cursor Agent 使用自己的工具，在当前会话的工作区里完成任务。

## 适用版本

插件声明支持的 DeepSeek Harness 版本是：

- 最低版本：`0.3.0-rc.5`
- 最高版本：`0.4.x`，不包含 `0.5.0`

也就是 `0.3.0-rc.5` 到 `0.4` 这一段，包括 `0.4.0-rc.1`。如果 DeepSeek Harness 版本不在这个范围内，安装时会被拒绝。

插件可在以下系统使用：

- Windows x64
- macOS Apple Silicon（arm64）

## 安装方式

安装前请先确认本机可以访问 GitHub。GitHub 地址不会经过 npm 安装源，需要这台电脑能直接访问 GitHub，或者已经配置代理。

### 方式一：在 DeepSeek Harness 中填写 GitHub 仓库地址

1. 打开 DeepSeek Harness。
2. 打开 **插件**，点击 **添加插件**。
3. 在输入框中填入这个仓库地址：

```text
https://github.com/it227/dsh-cursor-agent
```

4. 确认安装。DeepSeek Harness 会下载仓库并安装插件依赖。
5. 如果界面提示需要重启，请完全退出 DeepSeek Harness，再重新打开。
6. 打开 **设置 → 模型**，确认列表中出现 **Cursor**。

这种方式不需要先把仓库下载到本地。安装完成后，插件会出现在已安装列表中。

### 检查最新版本并在线更新

通过 GitHub 仓库地址安装后，可以在插件详情页检查仓库上的最新版本，并在线更新。

1. 打开 DeepSeek Harness 的 **插件**。
2. 在已安装列表中打开 **dsh-cursor-agent**。
3. 在 **版本信息** 中查看当前版本和仓库最新版本。
4. 点击 **检查最新版本**。
5. 如果出现 **在线更新**，点击后等待安装完成。
6. 完全退出 DeepSeek Harness，再重新打开。

作者发布更新时，需要同时提升 `package.json` 里的版本号并推送到这个仓库。只推送提交、不提升版本号时，检查结果会说明仓库有新提交，但不会提供在线更新。

如果当前安装的还是 `0.1.0`，那个版本还没有版本检查界面。需要先升到带版本检查的版本，不必先卸载：

- 如果已经安装插件市场，打开市场的 **已安装**，对 **dsh-cursor-agent** 执行更新。
- 如果没有插件市场，在这个插件所在的 profile 目录执行：

```sh
pnpm add github:it227/dsh-cursor-agent
```

然后完全退出并重新打开 DeepSeek Harness。之后就可以在插件详情页检查并在线更新。

### 方式二：先 git 下载，再指定插件目录安装

适合需要查看或修改源码的情况。

1. 把仓库克隆到本机：

```sh
git clone https://github.com/it227/dsh-cursor-agent.git
```

2. 进入插件目录，安装依赖：

```sh
cd dsh-cursor-agent
npm install
```

Windows 会安装 `@cursor/sdk-win32-x64`，macOS Apple Silicon 会安装 `@cursor/sdk-darwin-arm64`。不要把一台电脑上的 `node_modules` 直接复制到另一台系统不同的电脑上。

3. 打开 DeepSeek Harness 的 **插件**，点击 **添加插件**。
4. 填入插件目录的绝对路径，不要填相对路径。例如：

Windows：

```text
D:/path/to/dsh-cursor-agent
```

macOS：

```text
/Users/你的用户名/path/to/dsh-cursor-agent
```

5. 确认安装。如果界面提示需要重启，请完全退出 DeepSeek Harness，再重新打开。
6. 打开 **设置 → 模型**，确认列表中出现 **Cursor**。

二次开发时，改完源码后可以在插件目录运行：

```sh
npm test
```

如果这个目录已经通过方式二安装过，修改源码后请完全退出并重新打开 DeepSeek Harness，让客户端重新加载插件文件。

### 方式三：从 Releases 下载压缩包安装

适合不想使用 git 的情况。

1. 打开这个页面：

```text
https://github.com/it227/dsh-cursor-agent/releases
```

2. 下载最新版本的 `Source code (zip)`。
3. 解压后进入带版本号的目录，例如 `dsh-cursor-agent-0.1.1`。这一层目录里应能直接看到 `package.json`。
4. 进入该目录，安装依赖：

```sh
npm install
```

5. 打开 DeepSeek Harness 的 **插件**，点击 **添加插件**。
6. 填入解压后插件目录的绝对路径，不要填相对路径。
7. 确认安装。如果界面提示需要重启，请完全退出 DeepSeek Harness，再重新打开。
8. 打开 **设置 → 模型**，确认列表中出现 **Cursor**。

## 使用教学

### 1. 创建 Cursor API Key

1. 打开 Cursor 官方创建 API Key 的地址：https://cursor.com/dashboard/api-keys ，创建一个可用于运行 Agent 的 API Key。
2. 这个 Key 需要能列出模型，并能运行 Cursor Agent。
3. 用量记在这个 Key 所属的 Cursor 账号上。

不要把 API Key 发到聊天里，也不要写进这个仓库。

### 2. 在模型设置中保存 API Key

1. 打开 **设置 → 模型**。
2. 找到 **Cursor**，点击 **编辑**。
3. 在 **API 密钥** 中粘贴刚才创建的 Key。
4. 点击 **保存**。

保存后，插件会自动准备凭据字段。之后如果要更换 Key，仍在这个编辑页里粘贴新 Key 并保存即可。

### 3. 获取并保存可用模型

1. 再次打开 **Cursor** 的编辑页。
2. 点击 **获取可用模型**。
3. 在列表中勾选要使用的模型。
4. 点击 **更新列表**。
5. 可以拖动模型调整显示顺序。
6. 点击某个模型，可以查看或修改它的模型选项。
7. 不需要的模型可以删除。
8. 点击 **保存**。

对话里的模型选择器只显示这里已经保存的模型，顺序也和这里一致。

如果想重新配置，可以再次点击 **获取可用模型**，重新勾选后再保存。

### 4. 模型选项会按 Cursor 的模型信息填写

保存模型列表后，每个模型会按该模型在 Cursor 中的信息填写默认选项：

- **上下文窗口**：如果这个模型提供多个上下文大小，默认使用其中最低的那个。例如同时提供 256K 和 500K 时，默认是 256K。
- **最大输出 token 数**：Cursor 目前不公布这个值，所以保持为空。官方编辑器会在空输入框里显示 `128K` 提示，这只是界面提示，不是插件写入的值。
- **输入类型**：默认勾选 **文本**。Cursor 目前不公布图片输入，所以 **图片** 保持不勾选。
- **推理等级**：写入这个模型实际提供的全部等级。官方编辑器打开推理时只会先写入 low、medium、high；保存后，插件会把 Cursor 提供、但官方默认集合里没有的等级补上。Cursor 的 Extra High 会保存为官方等级 `xhigh`，编辑器里也显示为 `xhigh`。如果模型同时提供思考开关和推理等级，会写入完整等级列表；Cursor 允许关闭思考时，还会包含 `off`。

没有公布上下文窗口或推理等级的模型，对应选项会保持为空。

### 5. 在对话中使用 Cursor 模型

1. 新建或打开一个会话。
2. 在模型选择器中选择一个已保存的 Cursor 模型。
3. 发送任务。本机 Cursor Agent 会在当前会话的工作区中执行。

Harness 自己的工具不会转交给 Cursor。Cursor Agent 使用 Cursor 自己的工具。

### 6. 检查密钥和模型

可以让助手运行 `cursor_status`。它会说明 Cursor API Key 是否已配置，并列出这个 Key 当前可用的模型。

## 使用限制

- API Key 必须是能运行 Agent 的 Cursor 用户 Key 或服务账号 Key。
- 调用费用由该 Key 所属的 Cursor 账号承担。
- 当前支持 Windows x64 和 macOS Apple Silicon。
- DeepSeek Harness 版本需要落在上面写明的范围内。
