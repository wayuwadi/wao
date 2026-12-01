<script setup lang="ts">
defineProps<{ src: string }>()
defineEmits<{ preview: [src: string] }>()
</script>

<template>
  <button type="button" class="comment-thumbnail" aria-label="查看评论原图" aria-haspopup="dialog" @click.stop="$emit('preview', src)">
    <img :src="src" alt="评论图片" loading="lazy" draggable="false" />
  </button>
</template>

<style scoped>
.comment-thumbnail { display:inline-flex; vertical-align:middle; width:80px; height:60px; margin:2px; padding:0; overflow:hidden; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); background:var(--wao-bg-sub); cursor:zoom-in; }
.comment-thumbnail img { width:100%; height:100%; object-fit:cover; }
.comment-thumbnail:focus-visible { outline:2px solid var(--wao-primary); outline-offset:1px; }
</style>
