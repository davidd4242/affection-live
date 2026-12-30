import {defineTheme} from '@astryxdesign/core/theme';
import {neutralTheme} from '@astryxdesign/theme-neutral';

const sans = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif';
const mono = '"Geist Mono", ui-monospace, "SF Mono", Consolas, "PingFang SC", "Microsoft YaHei", monospace';

/** 圆润：参考 Kimi。暖黑底、大圆角、几乎没有线条。 */
export const round = defineTheme({
  name: 'live-round',
  extends: neutralTheme,
  tokens: {
    '--color-background-body': ['#FAFAF9', '#121212'],
    '--color-background-surface': ['#FFFFFF', '#1F1F1F'],
    '--color-background-card': ['#FFFFFF', '#1F1F1F'],
    '--color-background-popover': ['#FFFFFF', '#292928'],
    '--color-background-muted': ['#F1F1EF', '#2A2A29'],
    '--color-text-primary': ['#1B1B1A', '#DEDEDD'],
    '--color-text-secondary': ['#62625F', '#A3A3A0'],
    '--color-border': ['#E6E6E3', '#30302F'],
    '--color-border-control': ['#8C8C88', '#7A7A77'],
    '--color-accent': ['#1B1B1A', '#ECECEA'],
    '--color-on-accent': ['#FFFFFF', '#161616'],
    '--color-accent-muted': ['#1B1B1A14', '#FFFFFF1C'],
    '--color-text-accent': ['#1B1B1A', '#ECECEA'],
    '--color-icon-accent': ['#1B1B1A', '#ECECEA'],
    '--radius-inner': '7px',
    '--radius-element': '10px',
    '--radius-container': '18px',
    '--font-family-body': sans,
    '--font-family-heading': sans,
    '--font-family-code': mono,
  },
  components: {
    'segmented-control-item': {selected: {backgroundColor: 'light-dark(#FFFFFF, #4B4B49)', color: 'light-dark(#1B1B1A, #FFFFFF)'}},
  },
});

/** 硬朗：参考 OpenCode。近黑底、直角、细线、等宽字。 */
export const sharp = defineTheme({
  name: 'live-sharp',
  extends: round,
  tokens: {
    '--color-background-body': ['#FFFFFF', '#0B0B0B'],
    '--color-background-surface': ['#FFFFFF', '#121212'],
    '--color-background-card': ['#FFFFFF', '#121212'],
    '--color-background-popover': ['#FFFFFF', '#1A1A1A'],
    '--color-background-muted': ['#F2F2F2', '#1C1C1C'],
    '--color-text-primary': ['#0F0F0F', '#EDEDED'],
    '--color-text-secondary': ['#5E5E5E', '#949494'],
    '--color-border': ['#DADADA', '#2A2A2A'],
    '--color-accent': ['#0F0F0F', '#FFFFFF'],
    '--color-on-accent': ['#FFFFFF', '#0B0B0B'],
    '--radius-inner': '0px',
    '--radius-element': '0px',
    '--radius-container': '0px',
    '--font-family-body': mono,
    '--font-family-heading': mono,
  },
});
