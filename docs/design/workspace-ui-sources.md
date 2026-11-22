# EACbot 工作区界面来源

| 内容 | 来源 | 使用范围 |
| --- | --- | --- |
| 工作区和设置页 | EACbot 的 React 组件、本地样式与既有业务 Action | 左侧功能轨、会话栏、聊天区、设置页和手机抽屉。 |
| 导航抽屉 | `@radix-ui/react-dialog` 1.3.1，MIT | 提供对话框语义、焦点管理和按 Escape 关闭。 |
| 功能图标 | `@tabler/icons-react` 3.52.0，MIT | 会话、项目、任务、文件、音乐、搜索、设置等入口，以及折叠会话栏的切换控件。声明见 `NOTICE` 与 `third_party/tabler-icons/LICENSE`。 |
| 既有业务图标 | `lucide-react` 0.539.0，ISC，含 Feather MIT 声明 | 聊天、设置和业务页现有图标。 |
| 字体 | EACbot 现有 Fontsource 依赖，Geist、Geist Mono 和 Inter 5.3.0，OFL-1.1 | 沿用皮肤默认字体与显式字体偏好。 |
| 品牌与头像 | 现有 `public/app-icon.svg` 与 EACbot 头像组件 | 工作台标识、会话列表和聊天标题。历史资源的完整来源仍待核查。 |

左侧功能轨、会话栏、默认明暗色值和工作区几何按已保存的参考测量值实现；聊天标题按用户要求居中。参考中的工作流画布、CRM 和市场目录尚未实现。Herdr、例程、团队地图和插件中心仍通过原有动作进入各自页面。

运行时、样式、依赖清单和锁文件已移除参考界面组件包引用，界面改由本仓库自有的 React 组件、本地样式和上表所列依赖构成。
