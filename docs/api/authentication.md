# 认证 API

认证 API 提供用户注册、登录和个人资料管理功能。

## 使用共享 Casdoor 登录和注册

在房间使用的 Casdoor 组织内为 Annie 创建独立 OIDC 应用，启用授权码、登录会话和自动登录，令牌格式选 `JWT-Standard`。注册配置要求邮箱验证码。应用的 Redirect URLs 填写 `ANNIE_CASDOOR_CALLBACK_URL` 原值和 `ANNIE_CASDOOR_FRONTEND_ORIGIN` 加末尾斜杠的首页地址。签发地址取 Casdoor 的 HTTPS 根地址，例如 `https://auth.linany.com`。

在 ECS 的应用环境中填写 `.env.example` 的 `ANNIE_CASDOOR_*` 项，并通过现有 Compose 的 `backend.environment` 或运行时覆盖文件传入后端容器。生产环境的前端和 API 应通过同站的 HTTPS 域名访问，例如 `linany.com` 和 `api.linany.com`。前端配置一个规范域名，其他前端域名应重定向到该域名。用随机生成且至少 32 字符的值配置 `ANNIE_CASDOOR_COOKIE_SECRET`。`ANNIE_CASDOOR_ENABLED` 默认为 `false`。

| 路径 | 开启 Casdoor 后的行为 |
| --- | --- |
| `GET /api/v1/auth/config` | 返回 `{"provider":"casdoor"}`，关闭时返回 `{"provider":"legacy"}`。 |
| `GET /api/v1/auth/login?returnTo=/blog` | 浏览器导航到 Casdoor 登录页。`returnTo` 支持 Annie 前端路径。 |
| `GET /api/v1/auth/register?returnTo=/blog` | 浏览器导航到 Casdoor 注册页。 |
| `GET /api/v1/auth/callback` | 验证 OIDC 授权结果并设置 API 域名专用的 HttpOnly 会话 Cookie。 |
| `GET /api/v1/auth/me` | 通过会话 Cookie 返回现有的 `user` 数据。 |
| `POST /api/v1/auth/logout` | 校验前端来源，撤销本地会话并返回 `{ "redirectUrl": "…" }`，供浏览器导航退出 Casdoor。 |

在 Casdoor 模式下，跨源 API 请求携带凭据。写请求的 `Origin` 须与 `ANNIE_CASDOOR_FRONTEND_ORIGIN` 完全一致。原有密码登录、注册及其 Bearer JWT 在该模式下停用，已经登录的用户切换后通过 Casdoor 登录一次。应用会话最长保留七天。每个应用独立保存并撤销自身会话。

### 保留未关联的旧账号登录

切换期间可显式设置 `ANNIE_LEGACY_BRIDGE=true`。仅限仍有密码且未关联统一身份的旧账号，可在 `/login?legacy=1` 用原凭据登录博客。接口 `POST /api/v1/auth/legacy-login` 要求前端同源请求，签发博客会话 Cookie，不创建账号、不签发 JWT、不自动关联。在代理层为此路径限制频率。完成存量账号的归属核验并绑定后关闭开关。

### 迁移已有账号

1. 备份 Annie 数据库并应用新增身份列的 Prisma migration。记录需要保留的 `users.id`，尤其是管理员和作者账号。
2. 先核实旧账号归属和新邮箱验证状态，记录 Annie `users.id` 对应的 Casdoor 身份 `sub`。不要默认历史邮箱经过验证，也不要仅根据同名邮箱关联。
3. 通过受控的数据库操作，将对应的 OIDC issuer 与 Casdoor 用户 ID 写入原用户记录的 `casdoor_issuer` 与 `casdoor_subject`。检查字段都未绑定、身份全局唯一，并核对更新的行数。以 Casdoor 发现文档返回的 `issuer` 为准。
4. 部署支持两种模式的前端和后端，启用 `ANNIE_CASDOOR_ENABLED=true`，分别验证新建普通账号及一个已迁移账号。核对旧用户的 `id`、应用角色、文章和资料。

首次进入 Annie 的新 Casdoor 用户需要已验证邮箱，默认获得 `USER`。如果邮箱已属于其他 Annie 账户，回调会返回 `account_link_required`，由运维核实和关联。账户角色和内容归属沿用 Annie 数据库。

## 端点

以下请求示例使用原有认证模式。Casdoor 模式的资料 API 参数和响应结构相同，认证改用会话 Cookie。

### 注册

**POST** `/api/v1/auth/register`

注册新用户。

**请求体：**
```json
{
  "username": "testuser",
  "email": "test@example.com",
.com"  "password": "securepassword123"
}
```

**响应：**
```json
{
  "message": "注册成功",
  "user": {
    "id": "uuid",
    "username": "testuser",
    "email": "test@example.com",
    "role": "USER",
    "profile": null
  },
  "token": "jwt-token"
}
```

### 登录

**POST** `/api/v1/auth/login`

使用邮箱和密码登录。

**请求体：**
```json
{
  "email": "test@example.com",
  "password": "securepassword123"
}
```

**响应：**
```json
{
  "message": "登录成功",
  "user": {
    "id": "uuid",
    "username": "testuser",
    "email": "test@example.com",
    "role": "USER",
    "profile": null
  },
  "token": "jwt-token"
}
```

### 获取当前用户

**GET** `/api/v1/auth/me`

获取当前登录用户的信息。

**请求头：**
```
Authorization: Bearer <token>
```

**响应：**
```json
{
  "user": {
    "id": "uuid",
    "username": "testuser",
    "email": "test@example.com",
    "role": "USER",
    "profile": {
      "userId": "uuid",
      "displayName": "Test User",
      "avatarUrl": null,
      "bio": null
    }
  }
}
```

### 更新个人资料

**PUT** `/api/v1/auth/profile`

更新当前用户的个人资料。

**请求头：**
```
Authorization: Bearer <token>
```

**请求体：**
```json
{
  "displayName": "New Display Name",
  "bio": "My bio"
}
```

**响应：**
```json
{
  "message": "个人资料更新成功",
  "profile": {
    "userId": "uuid",
    "displayName": "New Display Name",
    "avatarUrl": null,
    "bio": "My bio"
  }
}
```

## 错误码

- `400` - 请求参数错误
- `401` - 未授权或无效凭证
- `409` - 用户名或邮箱已存在
- `500` - 服务器内部错误
