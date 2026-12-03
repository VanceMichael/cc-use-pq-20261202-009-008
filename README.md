# 征文评审与入藏工作台

围绕一场征文活动登记来稿、办理匿名评阅、签发名额结果、核对馆藏授权并完成入藏交接。示例活动和材料均为合成数据。应用使用 Node.js 22 的 SQLite，TypeScript 与类型声明通过锁文件固定。运行时无需第三方服务。

```sh
npm ci
npm run build
npm test
npm run acceptance
PRIZE_DB=./prize.sqlite PORT=8080 npm start
```

建议 Node.js 22.16 或同一主要版本的较新发行版。省略 `PRIZE_DB` 时启动临时内存台账，省略 `PRIZE_POLICY` 时读取 `src/sample.ts` 中的示例活动。要替换规程，把同一结构写成 JSON 并用 `PRIZE_POLICY` 指向文件。已有台账仅能使用内容一致的规程。台账保存稿件及内部评审材料，活动操作人员需控制本机文件、备份和服务访问权限。

## HTTP

默认只在环回地址监听。本文所列角色由本地受信操作端填写 `X-Desk-Actor`，请求中的执行人必须与它一致。挂接多用户入口时，接入方需要自行验证用户身份并设置这一请求头。

`POST /commands` 统一接收 `{action, actor, key, at, data}`。`at` 是活动规程中的整数分钟，写入顺序不能使时间倒退。每个执行人的 `key` 唯一，完全相同的操作重试返回原回执。错误返回带机器可读 `code` 的 JSON。

| 环节 | 写入操作 | 查询入口 |
| --- | --- | --- |
| 投稿 | `submit`、`withdraw` | `GET /works/{id}` 查看版本、当前决定和授权缺口 |
| 排班和评阅 | `fillPanel`、`applyAllocation`、`cast`、`recuse` | `POST /editors/allocate` 预览，`GET /reviews` 和 `/reviews/{alias}` 查看个人任务 |
| 评阅期勘误 | `raiseErrata`、`confirmErrata`、`reviewErrata` | `GET /editors/errata`、`GET /works/{id}/errata`、`GET /errata/{id}`、`GET /decisions/{id}/basis` |
| 编辑核查 | `raiseConcern`、`concludeConcern` | `GET /works/{id}/concerns?version=1`、`/editors/concerns` |
| 定选和公开 | `freeze`、`announce` | `GET /decisions`、`/decisions/{id}/handoff`、`/decisions/{id}/basis`、`/announcements/{id}` |
| 授权和馆藏 | `registerGrant`、`revokeGrant`、`offer`、`accept`、`acknowledgeRecall` | `POST /usage`、`GET /deposits`、`/deposits/{id}/proof`、`/deposits/manifest` |
| 待办与核对 | `acknowledge`、`tick` | `GET /inbox`、`/editors/replay`、`/editors/compare` |

采用示例规程时，`Lark` 可以发起第一笔来稿，例如：

```sh
curl --fail-with-body -H 'Content-Type: application/json' -H 'X-Desk-Actor: Lark' \
  --data '{"action":"submit","actor":"Lark","key":"First","at":5,"data":{"id":"BlueStory","previous":0,"title":"海雾散去","text":"无署名正文","authors":["Lark"],"language":"zh","category":"novel"}}' \
  http://127.0.0.1:8080/commands
```

在收稿期结束后才能分配。供稿人负责移除拟匿名材料中的身份线索，评委端仅传稿件匿名材料和本人的代号。分配预览随时可能过期，确认时使用预览时的台账版本、时间和指纹。回避会撤销同一任务的旧评分，原评分仍可由编辑核查。每项取有效评分中位数后按权重合成。同分先看有效票数，再看投稿时点和稿件编号；只冻结一次正式结果，公开发布由编辑单独确认。

评阅开启后收到的改动走勘误单：作者用 `raiseErrata` 提交改动（可只给 `title`、`byline` 署名写法，也可给 `text`、`language`、`category`、`authors`、`exclusions` 等完整新稿字段），再用 `confirmErrata` 按**正在生效的稿件**确认；编辑用 `reviewErrata` 给出 `register`（登记更正）、`revise`（受理实质性新稿）或 `reject`。复核办结前现行材料、面板与排名一律不变；作者发起的勘误须由另一名编辑复核（编辑代录时同样分离）。

- `register` 只原地改写现行版本的 `title`/`byline` 登记信息，不新增版本、不建面板、不换代号、不改截止时间，也不增加评委名额；同一面板上已发任务代号与有效评分全部继承，原评委仍可用原代号交评。提案里即使夹带旧正文等实质性字段也不会写入，只在勘误单留档为 `skippedFields`。评委端 `/reviews` 始终只返回匿名正文、语种、体裁、截止时间和评分项，看不到更正前后的标题或署名写法。
- `revise` 仅在 `now < reviewUntil` 时可受理：生成 `version+1` 的新稿件，旧版本未结任务按 `replaced` 关闭并通知评委，已交票、旧任务代号和旧面板完整留档（`/works/{id}/panel?version=N`、`/works/{id}/audit` 可回查），但旧票不再参与新稿排名；时间有余时对新版本重新 `fillPanel`/`applyAllocation` 即可。已过原评阅窗口的实质变更返回 `errata-review-closed`，不能在本届继续办理；登记更正不受该窗口限制，但须在冻结前办结。
- 同一稿存在多张待办勘误时，确认动作绑定当前生效版本的匿名条件指纹；后一张登记更正只作用于现行登记行，绝不会把已被实质新稿取代的旧正文带回。冻结前若仍有 `open`/`confirmed` 勘误，`freeze` 返回 `errata-pending`。
- `freeze` 的决议行记录当时的 `(work, version)` 与排名依据；`announce` 按该版本当前认可的登记信息生成标题与署名。`GET /decisions/{id}/basis` 给出每个入选版本关联的勘误编号、面板任务、每张票是否计入及中位数；`GET /editors/errata` 是勘误看板，`GET /works/{id}/errata` 供编辑与该稿作者查清全部勘误，`GET /errata/{id}` 含继承票与新旧评阅依据。已办结勘误按原编号在台账、事件与重放日志中回查。命令名同时提供 `submitErrata`（提交即确认）、`decideErrata`/`concludeErrata` 以及 `corrections` 系列别名和 `/editors/corrections`、`/corrections/{id}` 路由。

授权由每名作者登记给指定版本和语言、用途、地区，时间用半开区间。只有全体作者均满足计划范围，收件馆才可凭材料摘要签收。授权撤回后，有效覆盖尚存则继续使用，否则发待办并冻结后续使用，已签收馆随后确认。凭单可离线检查内容摘要、入选与签收的版本关系、所引用的授权和区间覆盖。来源真实性依赖用户从可信渠道取得凭单。撤回不会改写先前的签收材料。

## 本机台账

`npm run desk -- help` 列出命令。设置 `PRIZE_DB` 后，`apply commands.jsonl` 先检查全部记录的结构和操作号，再逐笔登记；遇业务错误停在具体行，前面已经登记的行保留。修正错误行后可以用原编号再运行，成功登记过的行返回原回执。 `replay Editor 3` 从操作日志复原第三笔后状态并核对原回执。 `compare Editor 1 3` 对比窗口两端稿件版本、签收状态及事件数量。 `errata Editor list` 输出勘误看板，`errata Editor ERRATA_ID` 输出单笔勘误及其评阅依据。 `verify FILE` 可直接核对离线凭单，完整性不符时返回退出码 2。
