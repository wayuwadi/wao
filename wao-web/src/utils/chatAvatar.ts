export async function avatarPng(file: File) {
  if (file.size > 20 * 1024 * 1024) throw Error('请选择 20 MB 以内的图片')
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 256
    const side = Math.min(img.naturalWidth, img.naturalHeight)
    canvas
      .getContext('2d')!
      .drawImage(
        img,
        (img.naturalWidth - side) / 2,
        (img.naturalHeight - side) / 2,
        side,
        side,
        0,
        0,
        256,
        256,
      )
    return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length)
  } finally {
    URL.revokeObjectURL(url)
  }
}
export const avatarColors = [
  '#4989ff',
  '#7957ed',
  '#36b5ff',
  '#00af99',
  '#299732',
  '#a5ae00',
  '#ef9810',
  '#ee7042',
  '#ec4899',
  '#9575cd',
] as const
