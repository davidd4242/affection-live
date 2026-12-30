// 把 assets/icon.svg 画成 1024 的 png：node_modules/.bin/electron scripts/build-icon.cjs
const {app, BrowserWindow} = require('electron'), fs = require('node:fs'), path = require('node:path');
app.dock?.hide(); app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  const w = new BrowserWindow({width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: {offscreen: true}});
  await w.loadURL('data:text/html,' + encodeURIComponent('<body style="margin:0">' + fs.readFileSync(path.join(__dirname, '../assets/icon.svg'), 'utf8').replace('<svg ', '<svg width="1024" height="1024" style="display:block" ')));
  await new Promise(r => setTimeout(r, 600));
  const im = await w.webContents.capturePage(); console.log(im.getSize()); fs.writeFileSync(path.join(__dirname, '../assets/icon.png'), im.toPNG()); app.quit();
});
