export const HOME_DAY_QUOTES: readonly string[] = [
  '留一点空白，再开始。',
  '把节奏放稳，重要的事一件一件来。',
  '不急着赶路，先照顾好此刻的专注。',
  '保留一点安静的空间，想法会自己长出来。',
  '小步推进，就已经是在往前走了。',
  '让日常有秩序，也让心里有留白。',
  '先完成眼下这一小步，剩下的慢慢来。',
  '今天也值得被温和而认真地对待。',
]

export const HOME_NIGHT_QUOTES: readonly string[] = [
  '夜幕已至，把节奏放慢，留一点安静的专注时光。',
  '今晚不用赶路，按自己的步调推进一点就好。',
  '每一次安静的积累，都会在明天慢慢发光。',
  '夜色适合收拢思绪，也适合安心休息。',
  '把白天的喧嚣放在门外，留一点时间给自己。',
  '哪怕只往前走一小步，今晚也算圆满。',
  '灯亮着的时候专注，累了就早点收工。',
  '安静下来，才能听见真正重要的声音。',
]

export function quotePool(isNight: boolean): readonly string[] {
  return isNight ? HOME_NIGHT_QUOTES : HOME_DAY_QUOTES
}

export function dailyQuoteSeed(dateKey: string): number {
  let hash = 0
  for (let i = 0; i < dateKey.length; i++) {
    hash = (hash * 31 + dateKey.charCodeAt(i)) >>> 0
  }
  return hash
}

export function pickHomeQuote(isNight: boolean, index: number): string {
  const pool = quotePool(isNight)
  const normalized = ((Math.trunc(index) % pool.length) + pool.length) % pool.length
  return pool[normalized]!
}

export function randomHomeQuoteIndex(isNight: boolean, exclude?: number): number {
  const pool = quotePool(isNight)
  if (pool.length <= 1) return 0
  const current =
    typeof exclude === 'number' && Number.isFinite(exclude)
      ? ((Math.trunc(exclude) % pool.length) + pool.length) % pool.length
      : -1
  let next = Math.floor(Math.random() * pool.length)
  if (next === current) {
    next = (next + 1 + Math.floor(Math.random() * (pool.length - 1))) % pool.length
  }
  return next
}
