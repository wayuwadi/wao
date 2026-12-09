export const defaultReactions =
  '👌 👍 🙏 💪 🫰 👏 🤜 🙌 ✅ 😀 😊 😄 😁 😆 😅 😂 🤣 🥰 😜 😎 🤓 😏 🤪 🥺 😭 😳 🤫 🫡 😒 🤧 😚 🫢 🙄 🌚 🙂 🐱 🐶 🌹 ❤️ 🎉 😌 🤭 😋 🤩 😍 😘 🥳 😇 💯 🔥 👀 🤔 👋 ✨ 💡 🚀 🎊 🤝 ☕ 🍰 💙 🫶 🌟 🤗 😴 🥲 😮 😬 😱 💕'.split(
    ' ',
  )
export const reactionLabel = (value: string) =>
  value.startsWith('fs|') ? value.split('|')[2] || value.split('|')[1] : value
