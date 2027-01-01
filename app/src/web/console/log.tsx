import {useEffect, useMemo, useRef, useState} from 'react';
import {ArrowUp, Gift as GiftIcon, Pause, Play, Trash2} from 'lucide-react';
import type {Log, LogWhy, VoteRun} from '../../shared/types.ts';
import {fmtAff, signedAff} from '../../shared/aff.ts';
import {Btn, I, Seg} from './kit';
import {roomDot} from './connect';
import {act, useWorld} from './net';

export type SetupGiftTarget = {id: string; name: string; icon: string};
type Filter = 'all' | 'gift' | 'chat' | 'sys';

const MAX_RENDER = 200;
const ROOM_LABEL = {off: '直播间没连', connecting: '正在连直播间', on: '直播间已连上', retry: '直播间重连中', error: '直播间连不上'} as const;
const WHY_LABEL: Record<LogWhy, string> = {votes_off: '礼物加票关着', aff_off: '礼物加好感关着', no_vote: '没在投票'};

const pad2 = (n: number) => String(n).padStart(2, '0');
const fmtTime = (ms: number) => {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};
const clock = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${pad2(s % 60)}`;
};

function useLeft(v: VoteRun | null) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!v?.running) return;
    const t = setInterval(() => tick(x => x + 1), 250);
    return () => clearInterval(t);
  }, [v?.running]);
  return !v ? 0 : v.running ? Math.max(0, v.left - (Date.now() - v.at)) : v.left;
}

const phaseLabel = (v: VoteRun, left: number) => {
  if (v.phase === 'vote' || v.phase === 'ask') return clock(left);
  if (v.phase === 'count') return '统计中';
  if (v.phase === 'choose') return '等你选';
  return '选好了';
};

export function LogPage({onSetupGift}: {onSetupGift: (g: SetupGiftTarget) => void}) {
  const liveLogs = useWorld(w => w.log);
  const run = useWorld(w => w.run);
  const project = useWorld(w => w.project);
  const room = useWorld(w => w.links.room);
  const guiding = useWorld(w => !!w.app.guiding);
  const left = useLeft(run.vote);

  const [filter, setFilter] = useState<Filter>('all');
  const [paused, setPaused] = useState(false);
  const [pinned, setPinned] = useState<Log[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef(liveLogs);
  liveRef.current = liveLogs;

  // 清空时同步解冻，确保画面立刻变空
  useEffect(() => {
    if (liveLogs.length === 0 && pinned !== null) setPinned(null);
  }, [liveLogs.length, pinned]);

  const source = paused || pinned !== null ? (pinned ?? liveLogs) : liveLogs;
  const shown = useMemo(
    () => source.filter(l => filter === 'all' || l.kind === filter).slice(0, MAX_RENDER),
    [source, filter],
  );

  const newerCount = useMemo(() => {
    if (!paused && pinned === null) return 0;
    const frozen = pinned ?? [];
    if (frozen.length === 0) return liveLogs.length;
    const idx = liveLogs.findIndex(x => x.id === frozen[0].id);
    return idx === -1 ? liveLogs.length : idx;
  }, [paused, pinned, liveLogs]);

  const togglePause = () => {
    if (paused) {
      setPaused(false);
      if ((listRef.current?.scrollTop ?? 0) <= 6) setPinned(null);
    } else {
      setPinned(pinned ?? liveRef.current);
      setPaused(true);
    }
  };

  const onScroll = () => {
    const top = listRef.current?.scrollTop ?? 0;
    if (top > 12) {
      if (pinned === null) setPinned(liveRef.current);
    } else if (!paused && pinned !== null) {
      setPinned(null);
    }
  };

  const jumpTop = () => {
    setPaused(false);
    setPinned(null);
    listRef.current?.scrollTo({top: 0, behavior: 'smooth'});
  };

  const clearLogs = () => {
    setPaused(false);
    setPinned(null);
    void act('log.clear', {});
  };

  const voteCard = run.vote ? project.story.cards.find(c => c.id === run.vote!.card) : null;

  return (
    <div className="logp page">
      <header className="lhead">
        <h1>日志</h1>
        <div className="lnow" aria-label="当前状态">
          <span className="lstat">好感度 <b>{fmtAff(run.aff)}</b><small>/100</small></span>
          <i className="lsep" aria-hidden/>
          {run.vote ? (
            <span className="lvote">
              <b className="lq" title={voteCard?.title ?? ''}>{voteCard?.title ?? '投票中'}</b>
              <em className="lt">{phaseLabel(run.vote, left)}</em>
              <span className="lscore" aria-label={`1 号 ${run.vote.votes[0]} 票，2 号 ${run.vote.votes[1]} 票`}>
                <b className="v1">{run.vote.votes[0]}</b>
                <i>:</i>
                <b className="v2">{run.vote.votes[1]}</b>
              </span>
            </span>
          ) : (
            <span className="weak">现在没有投票</span>
          )}
          <i className="lsep" aria-hidden/>
          <span className="who1"><i className={'dot ' + roomDot(room.state)}/>{room.state === 'on' && room.live === false ? '直播间已连上 · 没开播' : ROOM_LABEL[room.state]}</span>
          <span className="who1"><i className={'dot' + (room.login ? ' ok' : '')}/>{room.login ? '已登录' : '未登录'}</span>
          {!guiding && room.seen && (
            <span className="lseen" id="lg-seen">已收到 弹幕 <b>{room.seen.chat}</b> · 礼物 <b>{room.seen.gift}</b></span>
          )}
        </div>
        <div className="lctl">
          <Seg
            label="筛选日志"
            value={filter}
            set={setFilter}
            options={[['all', '全部'], ['gift', '礼物'], ['chat', '弹幕'], ['sys', '系统']]}
          />
          <span className="gap"/>
          {!paused && pinned !== null && newerCount > 0 && (
            <Btn sm kind="ghost" icon={ArrowUp} id="lg-top" onClick={jumpTop}>
              {newerCount} 条新记录
            </Btn>
          )}
          <Btn
            sm
            kind={paused ? 'primary' : 'ghost'}
            icon={paused ? Play : Pause}
            id="lg-pause"
            aria-pressed={paused}
            onClick={togglePause}
          >
            {paused ? `继续滚动${newerCount > 0 ? ` (${newerCount})` : ''}` : '暂停滚动'}
          </Btn>
          <Btn sm kind="ghost" icon={Trash2} id="lg-clear" disabled={liveLogs.length === 0} onClick={clearLogs}>
            清空
          </Btn>
        </div>
      </header>

      <section className="grp lcard" aria-label="日志列表">
        <div className="lth" aria-hidden>
          <span>时间</span>
          <span>谁</span>
          <span>内容</span>
          <span>结果</span>
          <span>之后</span>
        </div>
        <div className="lbody" ref={listRef} onScroll={onScroll} tabIndex={0} aria-label="日志记录，可滚动查看">
          {shown.length === 0 ? (
            <div className="lempty">
              <span>
                {source.length === 0
                  ? !guiding && room.state === 'on'
                    ? '已连上，等礼物和投票。弹幕只在投票时记录 1 和 2。'
                    : '还没有记录。连上直播间或开始模拟后，会显示在这里。'
                  : '这一类还没有记录'}
              </span>
            </div>
          ) : (
            <ul className="llist">
              {shown.map(l => (
                <li key={l.id} className={'lrow ' + l.kind}>
                  <time className="ltime">{fmtTime(l.at)}</time>
                  <span className="lwho" title={l.kind === 'sys' ? '系统' : l.who}>
                    {l.kind === 'sys' ? '系统' : l.who}
                  </span>
                  <span className="lmsg" title={l.text}>
                    {l.kind === 'gift' && (
                      <i className="lpic">
                        {l.icon ? (
                          <img src={l.icon} alt="" loading="lazy" referrerPolicy="no-referrer"/>
                        ) : (
                          <I of={GiftIcon} size={13}/>
                        )}
                      </i>
                    )}
                    <b>{l.text}</b>
                  </span>
                  <span className="lres">
                    {l.votes > 0 && l.side === 1 && <em className="ltag v1">1 号 +{l.votes} 票</em>}
                    {l.votes > 0 && l.side === 2 && <em className="ltag v2">2 号 +{l.votes} 票</em>}
                    {l.aff > 0 && <em className="ltag v1">好感 +{fmtAff(l.aff)}</em>}
                    {l.aff < 0 && <em className="ltag v2">好感 −{fmtAff(Math.abs(l.aff))}</em>}
                    {l.later !== undefined && <em className="ltag">投票后加好感 {signedAff(l.later)}</em>}
                    {l.tag === 'unset' && <em className="ltag warn">没设置</em>}
                    {l.tag === 'repeat' && <em className="ltag">重复，不算</em>}
                    {l.tag === 'off' && <em className="ltag">{l.why ? WHY_LABEL[l.why] : '未生效'}</em>}
                    {l.kind === 'gift' && l.tag === 'unset' && l.giftId && (
                      <Btn
                        sm
                        kind="line"
                        onClick={() => onSetupGift({id: l.giftId!, name: l.giftName || l.giftId!, icon: l.icon || ''})}
                      >
                        设置它
                      </Btn>
                    )}
                  </span>
                  <span className="lcnt" title={l.affNow !== undefined ? `此时好感 ${fmtAff(l.affNow)}` : undefined}>
                    {l.counts ? (
                      <>
                        <b className="v1">{l.counts[0]}</b>
                        <i>:</i>
                        <b className="v2">{l.counts[1]}</b>
                      </>
                    ) : (
                      <small className="weak">{l.affNow !== undefined ? `好感 ${fmtAff(l.affNow)}` : '—'}</small>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
