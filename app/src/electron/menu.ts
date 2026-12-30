/* 简体中文应用菜单：保持最简，发布版不提供开发者工具入口 */
import {app, Menu, type MenuItemConstructorOptions} from 'electron';

export function installAppMenu(isPackaged: boolean): void {
  const isMac = process.platform === 'darwin';
  if (isMac) {
    app.setAboutPanelOptions({
      applicationName: '好感度互动',
      applicationVersion: app.getVersion(),
    });
  }

  const template: MenuItemConstructorOptions[] = [];

  if (isMac) {
    template.push({
      label: '好感度互动',
      submenu: [
        {label: '关于好感度互动', role: 'about'},
        {type: 'separator'},
        {label: '隐藏好感度互动', role: 'hide'},
        {label: '隐藏其他', role: 'hideOthers'},
        {label: '显示全部', role: 'unhide'},
        {type: 'separator'},
        {label: '退出好感度互动', role: 'quit'},
      ],
    });
  }

  template.push({
    label: '编辑',
    submenu: [
      {label: '撤销', role: 'undo'},
      {label: '重做', role: 'redo'},
      {type: 'separator'},
      {label: '剪切', role: 'cut'},
      {label: '复制', role: 'copy'},
      {label: '粘贴', role: 'paste'},
      {label: '全选', role: 'selectAll'},
    ],
  });

  const windowSubmenu: MenuItemConstructorOptions[] = [
    {label: '最小化', role: 'minimize'},
    {label: '关闭', role: 'close'},
  ];
  if (isMac) {
    windowSubmenu.push({type: 'separator'}, {label: '前置全部窗口', role: 'front'});
  }
  if (!isPackaged) {
    windowSubmenu.push({type: 'separator'}, {label: '检查画面', role: 'toggleDevTools'});
  }
  template.push({label: '窗口', submenu: windowSubmenu});

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
