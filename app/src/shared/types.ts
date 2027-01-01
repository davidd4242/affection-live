/* 前后端共用的数据格式。改这里要同时改 docs/后端任务书.md。
   原则：所有状态只在引擎里；中控台发命令、收推送；OBS 画面只收推送。 */

export type Side = 0 | 1 | 2;
export type Pair = [number, number];

// ───────── 工程（可以导出）─────────
export type Option = {text: string; delta: number};
export type Card = {
  id: string;
  kind: 'ask' | 'end';
  /** ask 只能是 rise / fall；end 可以是 now（走到就直接到） */
  when: 'rise' | 'fall' | 'now';
  /** 0–100，when 为 now 时不用 */
  value: number;
  /** 画布位置。ask 和有数值的 end，横坐标由 value 决定，x 只给 now 的结局用 */
  x: number; y: number;
  title: string;
  /** 提醒自己，只有主播看得到 */
  note: string;
  /** ask 固定两个；end 是空数组 */
  options: Option[];
  /** 离开触发区再回来时，再问一次（只多问一次） */
  again: boolean;
  /** 这张卡的投票秒数，0 = 跟总设置 */
  seconds: number;
};
export type Wire = {id: string; from: string; option: 0 | 1; to: string};

export type VoteSet = {
  /** 弹幕投票总开关 */
  danmaku: boolean;
  seconds: number;
  /** 每人只算一票，改投算最后一次 */
  once: boolean;
  /** 时间到后多收几秒 */
  grace: number;
  /** 平票自动加时几秒，0 = 不加时，直接等主播选 */
  tie: number;
  /** 起步票数，只影响画面上的比例 */
  floor: number;
  /** 选项卡什么时候缩到旁边：start 一弹出就在旁边；after 先在中间，过几秒自动缩；button 只在主播按按钮时缩 */
  mini: 'start' | 'after' | 'button';
  /** mini 为 after 时，弹出后过几秒缩（1–600） */
  miniAfter: number;
};
export type GiftRule = {id: string; name: string; icon: string; price: number; votes: number; aff: number};
export type GiftSet = {votes: boolean; aff: boolean; table: GiftRule[]; other: {aff: number};
  /** 算 1 号、2 号票的礼物 id，每边可以有多种，必须在 table 里；同一种不能两边都有。没列出来的只加好感 */
  pick: [string[], string[]]};
export type Look = {
  name: string;
  /** data:image/... 或空 */
  avatar: string;
  c1: string; c2: string;
  /** 选项框底色浓度 0–100 */
  base: number;
  fill: 'up' | 'right';
  layout: 'row' | 'column';
  skin: 'soft' | 'glass';
  /** 好感条样式：top = 贴着画面顶端的横条，圆形大头像探出来；card = 角落里的小卡片 */
  barStyle: 'top' | 'card';
  /** 横条和胶囊的颜色，只给 top 用 */
  barColor: string;
  /** 好感条位置 */
  bar: 'left' | 'center' | 'right' | 'off';
  /** 选项框位置 */
  place: 'middle' | 'low';
  /** 选项框缩小后靠哪边 */
  side: 'left' | 'right';
  /** 整体大小百分比 70–130 */
  scale: number;
  showQuestion: boolean;
  showEnd: boolean;
  speed: 'slow' | 'normal' | 'fast';
};
/** 剧情走到哪里 */
export type Progress = {
  aff: number;
  /** 当前这条线上正在等的卡片（不含没有线接进来的自由卡片） */
  wait: string[];
  done: string[];
  /** 已经用掉“再问一次”的卡片 */
  asked2: string[];
  path: {card: string; option: 0 | 1}[];
  /** 走到的结局卡片 id */
  over: string;
};
export type Story = {start: number; cards: Card[]; wires: Wire[]};
export type Project = {id: string; title: string; updated: number; story: Story; vote: VoteSet; gift: GiftSet; look: Look; progress: Progress};
export type ProjectInfo = {id: string; title: string; updated: number; asks: number; ends: number};

/** 导出的文件 */
export type FileV3 = {
  format: 'affection-timeline'; version: 3; kind: 'template' | 'project'; title: string;
  start: number; cards: Card[]; wires: Wire[];
  /** 下面四项只有 kind 为 project 才有 */
  vote?: VoteSet; gift?: GiftSet; look?: Look; progress?: Progress;
};

// ───────── 运行状态（推送）─────────
export type Phase = 'ask' | 'vote' | 'count' | 'choose' | 'result';
export type VoteRun = {
  card: string;
  phase: Phase;
  votes: Pair;
  /** 投过票的人数 */
  people: number;
  /** 投票期间先攒着的礼物好感，投票结束后一次加上 */
  later: number;
  /** 剩余毫秒，以 at 这一刻为准；running 为 true 时前端自己往下减 */
  left: number; total: number; running: boolean; at: number;
  /** 主播按了暂停，或弹幕断线自动暂停 */
  paused: '' | 'user' | 'offline';
  /** choose 阶段等主播选的原因 */
  why: '' | 'tie' | 'none';
  winner: Side;
  /** 主播想不想缩到旁边。时间到了照样保留，画面那边用的是 OverlayState 里算好的 small */
  small: boolean;
};
/** 下一步：接下来可能弹出的卡片，最接近的排前面 */
export type Next = {
  card: string;
  /** 还差几点；now 的结局是 0 */
  need: number;
  /** 0–1，从开始等它时的好感值走到触发值的比例 */
  progress: number;
  /** 条件已经达到，正在排队 */
  due: boolean;
  /** 自由卡片（没有线接进来） */
  free: boolean;
};
export type Run = {
  on: boolean;
  aff: number;
  vote: VoteRun | null;
  next: Next[];
  done: string[];
  path: Progress['path'];
  over: string;
  canUndo: boolean;
};
export type LogWhy = 'votes_off' | 'aff_off' | 'no_vote';
export type Log = {
  id: number; at: number; who: string; kind: 'chat' | 'gift' | 'sys'; text: string;
  side: Side; votes: number; aff: number;
  /** repeat 重复没加票；off 开关关了或没在投票；unset 没设置好感 */
  tag: '' | 'repeat' | 'off' | 'unset';
  sim: boolean;
  /** 这条礼物先攒着、投票结束后才加的好感 */
  later?: number;
  /** 处理完这一条之后 1 号和 2 号的票数（不在投票就没有） */
  counts?: Pair;
  /** 处理完之后的好感度 */
  affNow?: number;
  /** 礼物图标（表里有才带） */
  icon?: string;
  /** tag 为 off 时的具体原因；已有 tag 能表达的不重复写 */
  why?: LogWhy;
  /** 礼物原始编号与名字，用于“设置它” */
  giftId?: string;
  giftName?: string;
};
export type Fx = {type: 'gift'; side: 1 | 2; votes: number; text: string} | {type: 'aff'; delta: number};
export type Links = {
  room: {
    id: string; title: string;
    state: 'off' | 'connecting' | 'on' | 'retry' | 'error';
    /** 出错时给人看的一句简体中文 */
    message: string;
    login: boolean; user: string;
    /** B 站 live_status === 1 时为 true，非 1 为 false，取不到或未连时省略 */
    live?: boolean;
    /** 本次主动连接以来从真实直播间收到的弹幕和礼物条数（没连过时省略） */
    seen?: {chat: number; gift: number};
  };
  /** 正在打开 OBS 画面的个数（不算中控台里的预览） */
  obs: number;
  sim: boolean;
};
export type AppSet = {theme: 'light' | 'dark' | 'system'; room: string; current: string; port: number; guided: boolean};
export type AppInfo = {set: AppSet; version: string; desktop: boolean; overlayUrl: string; /** 端口被占用等需要告诉用户的话 */ notice: string; /** 正在新手练习中 */ guiding: boolean};

export type OverlayGift = {name: string; icon: string};
/** 一边的礼物：最多列几种，more 是没列出来的还有几种 */
export type OverlayGifts = {list: OverlayGift[]; more: number};
/** 给 OBS 画面的全部内容；不含观众名字、直播间号、提醒 */
export type OverlayState = {
  look: Look; aff: number; floor: number;
  vote: (Omit<VoteRun, 'card' | 'people' | 'later' | 'why'> & {question: string; options: [string, string];
    /** 两边各算哪些礼物；没标、礼物加票关了、或这种礼物算 0 票时不列 */
    gifts: [OverlayGifts, OverlayGifts];
    /** 弹幕投票开着 */
    chat: boolean}) | null;
  /** 结局名字；没走到或关闭显示时为空 */
  ending: string;
};

// ───────── WebSocket ─────────
/** 服务器推给中控台 */
export type ConsolePush =
  | {type: 'app'; app: AppInfo}
  | {type: 'list'; list: ProjectInfo[]}
  /** by = 是哪个连接改的，自己改的可以忽略 */
  | {type: 'project'; project: Project; by: string}
  | {type: 'run'; run: Run}
  | {type: 'links'; links: Links}
  /** 新的在前；reset 表示整个换掉 */
  | {type: 'log'; items: Log[]; reset: boolean}
  | {type: 'fx'; fx: Fx}
  | {type: 'overlay'; overlay: OverlayState}
  | {type: 'hello'; client: string};
/** 服务器推给 OBS 画面 */
export type OverlayPush = {type: 'overlay'; overlay: OverlayState} | {type: 'fx'; fx: Fx};

export type RoomGift = {id: string; name: string; icon: string; price: number};
export type ProjectPatch = {title?: string; story?: Story; vote?: VoteSet; gift?: GiftSet; look?: Look};

/** 中控台发的命令：名字 → [参数, 返回] */
export type Commands = {
  'app.set': [Partial<Pick<AppSet, 'theme' | 'room'>>, void];
  'project.new': [{title: string}, {id: string}];
  'project.open': [{id: string}, void];
  'project.copy': [{id: string}, {id: string}];
  'project.rename': [{id: string; title: string}, void];
  'project.remove': [{id: string}, void];
  /** 改当前工程。每个字段整块替换，不做深层合并 */
  'project.patch': [ProjectPatch, void];
  'project.export': [{id: string; kind: 'template' | 'project'}, {name: string; text: string}];
  /** 只看不存 */
  'project.check': [{text: string}, {title: string; kind: 'template' | 'project'; asks: number; ends: number}];
  /** 存成新的一份并打开 */
  'project.import': [{text: string}, {id: string}];

  'run.start': [{}, void];
  'run.stop': [{}, void];
  /** 重来：好感回到 story.start，清空走过的路 */
  'run.restart': [{}, void];
  'run.undo': [{}, void];
  'run.aff': [{add?: number; set?: number}, void];
  /** 马上弹出某张卡片 */
  'run.pop': [{card: string}, void];
  /** 把某张卡片设为下一步 */
  'run.goto': [{card: string}, void];
  /** 收起：取消当前投票，不算结果 */
  'run.hide': [{}, void];
  'run.pause': [{on: boolean}, void];
  /** 选项卡缩到旁边 / 回到中间 */
  'run.small': [{on: boolean}, void];
  'run.extend': [{seconds: number}, void];
  /** 提前结束，马上按现在的票数算 */
  'run.finish': [{}, void];
  /** 主播直接选一边 */
  'run.pick': [{side: 1 | 2}, void];

  /** speed：每秒大约几条弹幕 */
  'sim.start': [{speed: number}, void];
  'sim.stop': [{}, void];
  'sim.say': [{side: 1 | 2}, void];
  'sim.gift': [{gift: string; count: number}, void];

  'room.connect': [{room: string}, void];
  'room.disconnect': [{}, void];
  'room.login': [{}, void];
  'room.logout': [{}, void];
  'room.gifts': [{room: string}, RoomGift[]];

  /** 绿底备用窗口 */
  'window.green': [{on: boolean}, void];

  /** 清空内存日志，不影响票数和进度 */
  'log.clear': [{}, void];

  /** 新手练习：切到独立练习工程 */
  'guide.start': [{}, void];
  /** 结束练习（或跳过教程）：恢复原工程并记下已看过 */
  'guide.end': [{}, void];
};
export type Cmd = keyof Commands;
export type Request<C extends Cmd = Cmd> = {id: number; cmd: C; args: Commands[C][0]};
export type Reply = {re: number; ok: true; data: unknown} | {re: number; ok: false; error: string};
