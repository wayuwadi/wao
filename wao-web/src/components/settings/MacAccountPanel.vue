<script setup lang="ts">
import { ref } from 'vue'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { macSession } from '@/api/mac'

const session = useSessionStore()
const workspace = useDataStore()
const mayDownload = ref(false)
const partner = ref(''), title = ref(''), message = ref(''), busy = ref(false)
type Client = ReturnType<typeof macSession>
const pairs = ref<Awaited<ReturnType<Client['libraries']>>>([])
async function run(action: (client: Client) => Promise<string>) {
  if (!session.account || busy.value) return
  busy.value = true
  message.value = '正在核验…'
  try { message.value = await action(macSession(session.account)) }
  catch (e) { message.value = e instanceof Error ? e.message : '请检查网络及桌面同步权限' }
  finally { busy.value = false }
}
async function inspect(client: Client) {
  partner.value = (await client.status()).partner
  mayDownload.value = true
  const rows = await client.libraries()
  pairs.value = rows.filter(k => k.status?.startsWith('双人:'))
  await workspace.hydrate(['knowledge'])
  return `同步正常 · 可见知识库 ${rows.length} · 双人共享 ${pairs.value.length} · 服务器备份 ${(await client.backups()).length}`
}
function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void run(async client => '服务器已保存并回读校验 · SHA-256 ' + await client.verifyBackup(file))
}
async function create(client: Client) {
  await client.createPair(title.value.trim(), partner.value)
  title.value = ''
  return '已创建并回读双人知识库 · ' + await inspect(client)
}
</script>

<template>
  <div class="card">
    <div class="card-title">桌面端 · 同步与备份</div>
    <button class="btn-ghost" :disabled="busy" @click="run(inspect)">检查桌面同步</button>
    <p class="hint" role="status" style="overflow-wrap:anywhere">{{ message }}</p>
    <p v-if="mayDownload" class="hint">
      <a href="/api/desktop-updates/windows/download" download>下载 Windows 桌面版</a>
      · <a href="/api/desktop-updates/mac/download" download>下载 Mac 桌面版（Apple 芯片）</a>
    </p>
    <template v-if="partner">
      <div class="hint">新库仅你和 {{ session.memberById(partner).name }}（{{ partner }}）可以查看和编辑。</div>
      <form class="credential-form" @submit.prevent="run(create)">
        <input v-model="title" required maxlength="128" placeholder="双人知识库名称" />
        <button class="btn-primary" :disabled="busy || !title.trim()">新建双人知识库</button>
      </form>
      <div v-for="row in pairs" :key="row.id" class="mem-row">
        <span class="mem-name">{{ row.title }}</span>
        <button v-if="!row.shared" class="btn-ghost" :disabled="busy"
          @click="run(async client => { await client.revoke(row); return inspect(client) })">停止共享</button>
      </div>
    </template>
    <label class="hint">将加密备份另存到当前账号的服务器备份区，并下载回读校验。网页支持 64 MiB 以内的文件，更大备份请使用桌面客户端。
      <input type="file" accept=".waobak" :disabled="busy" @change="upload" />
    </label>
  </div>
</template>
