// JARMANA wordmark, built letter by letter so the columns always line up.

const L = {
  J: ['     ██╗', '     ██║', '     ██║', '██   ██║', '╚█████╔╝', ' ╚════╝ '],
  A: [' █████╗ ', '██╔══██╗', '███████║', '██╔══██║', '██║  ██║', '╚═╝  ╚═╝'],
  R: ['██████╗ ', '██╔══██╗', '██████╔╝', '██╔══██╗', '██║  ██║', '╚═╝  ╚═╝'],
  M: ['███╗   ███╗', '████╗ ████║', '██╔████╔██║', '██║╚██╔╝██║', '██║ ╚═╝ ██║', '╚═╝     ╚═╝'],
  N: ['███╗   ██╗', '████╗  ██║', '██╔██╗ ██║', '██║╚██╗██║', '██║ ╚████║', '╚═╝  ╚═══╝'],
};

export const BANNER_LINES = Array.from({ length: 6 }, (_, row) => [...'JARMANA'].map((ch) => L[ch][row]).join(' '));
export const BANNER_WIDTH = Math.max(...BANNER_LINES.map((l) => [...l].length));

// Sunset gradient, top to bottom.
export const BANNER_COLORS = ['#FFB25B', '#FF8A4C', '#FF6461', '#F2477F', '#C94BB0', '#8E5BE0'];

const fg = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return `\x1b[38;2;${n >> 16};${(n >> 8) & 255};${n & 255}m`;
};

export function bannerText(columns = 100) {
  const reset = '\x1b[0m';
  if (columns < BANNER_WIDTH + 2) return `\n${fg('#FF6461')}\x1b[1m✻ J A R M A N A${reset}\n`;
  const art = BANNER_LINES.map((l, i) => `${fg(BANNER_COLORS[i])}${l}${reset}`).join('\n');
  return `\n${art}\n\x1b[90m Opus decides · Gemini executes · Claude Code inside${reset}\n`;
}

export function printBanner(columns) {
  process.stdout.write(bannerText(columns) + '\n');
}

// Compact 3-row wordmark for the pinned header (the big one is 6 rows).
const S = {
  J: ['  ▀█', '   █', '▀▄▄▀'],
  A: ['▄▀▀▄', '█▄▄█', '█  █'],
  R: ['█▀▀▄', '█▄▄▀', '█  █'],
  M: ['█▄ ▄█', '█ ▀ █', '█   █'],
  N: ['█▄  █', '█ ▀▄█', '█   █'],
};
export const SMALL_LINES = Array.from({ length: 3 }, (_, row) => [...'JARMANA'].map((ch) => S[ch][row]).join(' '));
export const SMALL_WIDTH = Math.max(...SMALL_LINES.map((l) => [...l].length));
export const SMALL_COLORS = ['#FFB25B', '#FF6461', '#C94BB0'];
