<script setup lang="ts">
import { ref, onBeforeUnmount } from "vue";
import { invoke } from "@tauri-apps/api/core";
const row = ref<{ title: string; body: string }>();
async function refresh() {
  try {
    row.value = await invoke("workspace", {
      action: "read",
      args: {},
      profile: "",
    });
  } catch {
    row.value = undefined;
  }
}
void refresh();
const timer = setInterval(refresh, 1000);
onBeforeUnmount(() => clearInterval(timer));
</script>
<template>
  <article v-if="row">
    <h1>{{ row.title }}</h1>
    <div style="white-space: pre-wrap; overflow-wrap: anywhere">
      {{ row.body }}
    </div>
  </article>
  <article v-else>已锁定或内容不可用</article>
</template>
