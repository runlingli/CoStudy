# 设计稿验收（2026-12-29）

验收对象：Design 画布「从首页到对战」一页（K 系列，约 140 张，电脑和手机各一套，白天和夜晚两种配色）。截了 18 张关键画面逐张看，对照了现在的代码（redesign-rooms 分支）。

## 整体

- 配色已经按选定的「五 偏白」做白天、「四 夜晚」做深色，两套变量和代码里的 rooms.css 一致。
- 首页、章节、房间、读原文、选场景、对决、结算、信用分面板、夜晚模式，代码里都已经有了。
- 画面质量高，立体小物件风格前后统一，可以直接按稿实现。

## 要改的地方

1. **过线规则文档过时（已改）。** design-prompt.md 原来写「8 题至少掌握 6 题」，设计稿和服务端（rooms.js 的 PASS = 7）都是 7 题，已把文档改成 7。
2. **产品范围文档过时（已改）。** PLAN-DESIGN.md 还写「固定搭档，不做陌生人匹配」，K 系列已经有陌生人房间、信用分、共学时间、举报和屏蔽。要么更新文档，要么明确第一版砍掉哪些。
3. **等人页的计时（KWaiting，代码里已改）** 0:02 漂在页面最右边，离房间号很远，看不出是在计时。建议放在房间号同一行紧挨着，或者放进 Copy link 按钮下面。
4. **对决刚打开时全黑（DeskDuel，已改）。** 场景图加载要两三秒，这段时间只有黑底和一个倒计时数字。建议加一个淡入的场景缩略图或加载条。
5. **结算页看不出谁赢（KResult，已改）。** 1012 对 968 两个分数颜色一样；战绩页里赢的人分数带颜色，结算页应该一致。
6. **内页的标志只有图标、没有 CoStudy 字（已改）**，首页有字。从首页点进章节时标志会变短一截，建议统一。
7. **长名字（KDates）** 「aaaaaaaaaaaaaaaa_01」和右边的信用分挤在一起，现在靠省略号截断。可以给名字和信用分之间留最小间距。

## 今晚已按稿做完

- 战绩页（KHistory、KMissed、KPeople）：每一局都存下来（新表 round_log），按月份分组，8 个小格显示每题是自己答对、被救回还是没救回，赢的一方分数带颜色；答错的题汇总，Show answer 后 Got it 就不再出现；第三栏 People 每人一行，点进去看和这个人的所有局。头像面板里加了 History 入口。服务端测试 14 个全过。

## 已按稿子做完的画面

- 约朋友定时间的往返：KInvite、KInviteOpen、KReply、KAnotherTime、KComing。
- 注册和邮箱验证码：KSignUp、KSignUpCode、KLogIn。
- 共学时间 KStudyHour，举报 KReport，屏蔽名单 KBlocked，删除账号 KDeleteAccount。
- 约同一个人下一次：KNextTime、KAskSent、KAskGot。
- 四封邮件 MailCode、MailSoon、MailAsk、MailHere。
- 陌生人局一人过线：KSoloPass、KSoloMiss。学习时长：KTime、KTimeDay。从名单里删人：KRemoveFriend。

## 和稿子不一样的地方

- KInviteOpen：稿子里朋友填个名字就能入座，现在要先用邮箱登录。要不要支持不注册的访客，等第一版范围定了再说。
- KStudyHour：开始前 10 分钟配对，先配同一章，再配最近的章节；落单的人会收到邮件。
- KNextTime：两人还没一起学过时，多出选主题和章节的两个下拉框。
- 首页的邀请卡片多一个 Another time，和邮件里的按钮一致。
- KSoloPass、KSoloMiss：分数在对决结算页，按 Continue 回到房间页再选下一步；稿子里是同一页。
- KSplit 还没按稿子做：朋友局连续两次没过线，房间直接关闭，没有 Try again together。
