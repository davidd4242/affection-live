import {createHash} from 'node:crypto';import {inflateSync} from 'node:zlib';
const UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
let ck='';const J=async(u)=>(await fetch(u,{headers:{'User-Agent':UA,Referer:'https://live.bilibili.com/',Cookie:ck},signal:AbortSignal.timeout(10000)})).json();
const T=[46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13];
const spi=await J('https://api.bilibili.com/x/frontend/finger/spi');ck=`buvid3=${spi.data.b_3}; buvid4=${encodeURIComponent(spi.data.b_4)}`;
const rec=await J('https://api.live.bilibili.com/xlive/web-interface/v1/webMain/getMoreRecList?platform=web').catch(e=>({e}));
const L=(rec.data?.recommend_room_list||[]).sort((a,b)=>b.online-a.online);console.log('rooms found',L.length,rec.code);const room=L[0]?.roomid||7734200;
const nav=await J('https://api.bilibili.com/x/web-interface/nav');const k=[nav.data.wbi_img.img_url,nav.data.wbi_img.sub_url].map(u=>u.split('/').pop().split('.')[0]).join('');const mix=T.map(i=>k[i]).join('');
const sign=p=>{p={...p,wts:Math.floor(Date.now()/1000)};const q=Object.keys(p).sort().map(x=>`${x}=${encodeURIComponent(p[x])}`).join('&');return q+'&w_rid='+createHash('md5').update(q+mix).digest('hex')};
const plain=await J(`https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?id=${room}&type=0`);console.log('getDanmuInfo unsigned code',plain.code);
const inf=await J(`https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?${sign({id:room,type:0,web_location:'444.8'})}`);console.log('getDanmuInfo signed code',inf.code,inf.message);
const g=await J(`https://api.live.bilibili.com/xlive/web-room/v1/giftPanel/roomGiftList?platform=pc&room_id=${room}&area_parent_id=1&area_id=21&source=live`).catch(e=>({code:String(e)}));
const gl=g.data?.gift_config?.base_config?.list||[];console.log('gift list code',g.code,'count',gl.length,'sample',gl.slice(0,3).map(x=>({id:x.id,name:x.name,price:x.price,coin:x.coin_type,img:!!x.img_basic})),'panel',(g.data?.gift_data?.room_gift_list?.gold_list||[]).length);

const S={rooms:0,dm:0,masked:0,uid0:0,only1or2:0,gift:0,gmask:0,guid0:0,coin:{},cmds:{}};let ex;
const pk=(op,b)=>{const d=Buffer.from(b),o=Buffer.alloc(16+d.length);o.writeUInt32BE(o.length,0);o.writeUInt16BE(16,4);o.writeUInt16BE(1,6);o.writeUInt32BE(op,8);o.writeUInt32BE(1,12);d.copy(o,16);return o};
const rd=b=>{for(let i=0;i<b.length;){const l=b.readUInt32BE(i),v=b.readUInt16BE(i+6),op=b.readUInt32BE(i+8),d=b.subarray(i+16,i+l);i+=l;if(op===8){S.rooms++;continue}if(op!==5)continue;if(v===2){rd(inflateSync(d));continue}
const m=JSON.parse(d.toString()),c=m.cmd.split(':')[0];if(/GIFT|COMBO|GUARD|SUPER/.test(c))S.cmds[c]=(S.cmds[c]||0)+1;
if(c==='DANMU_MSG'){S.dm++;const u=m.info[2];if(/\*/.test(u[1]))S.masked++;if(!u[0])S.uid0++;if(/^[1１]+$|^[2２]+$/.test(m.info[1]))S.only1or2++}
if(c==='SEND_GIFT'){S.gift++;const x=m.data;if(/\*/.test(x.uname))S.gmask++;if(!x.uid)S.guid0++;S.coin[x.coin_type]=(S.coin[x.coin_type]||0)+1;ex=ex||{giftId:x.giftId,giftName:x.giftName,num:x.num,price:x.price,total_coin:x.total_coin,coin_type:x.coin_type,has_tid:!!x.tid,blind:!!x.blind_gift}}}};
for(const r of L.slice(0,8)){try{const i=await J(`https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?${sign({id:r.roomid,type:0,web_location:'444.8'})}`);if(i.code){console.log('code',i.code);continue}
const h=i.data.host_list[0],w=new WebSocket(`wss://${h.host}:${h.wss_port}/sub`);w.binaryType='arraybuffer';w.onopen=()=>{w.send(pk(7,JSON.stringify({uid:0,roomid:r.roomid,protover:2,platform:'web',type:2,buvid:spi.data.b_3,key:i.data.token})));w.send(pk(2,''))};w.onmessage=e=>rd(Buffer.from(e.data))}catch(e){console.log('err',e.message)}await new Promise(z=>setTimeout(z,400))}
setTimeout(()=>{console.log(S);console.log('gift example',ex);process.exit()},40000);
