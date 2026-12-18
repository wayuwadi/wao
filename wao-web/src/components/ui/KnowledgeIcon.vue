<script setup lang="ts">
defineProps<{
  kind: 'doc' | 'folder' | 'template' | 'spreadsheet' | 'drawing'
}>()
</script>

<template>
  <span class="kb-create-icon" :class="`kb-create-icon--${kind}`" aria-hidden="true">
    <!-- 文档：语雀蓝白卡片文档图标 -->
    <svg v-if="kind === 'doc'" viewBox="0 0 20 20" fill="none">
      <rect x="2.75" y="2.25" width="14.5" height="15.5" rx="3" fill="var(--wao-bg-card)" stroke="var(--wao-primary)" stroke-width="1.5" />
      <rect x="5.5" y="5.5" width="5.5" height="2.4" rx="0.8" fill="var(--wao-primary)" />
      <path d="M5.5 10.6h9M5.5 13.6h6.5" stroke="var(--wao-primary)" stroke-width="1.4" stroke-linecap="round" />
    </svg>
    <!-- 表格：语雀绿色网格表格图标 -->
    <svg v-else-if="kind === 'spreadsheet'" viewBox="0 0 20 20" fill="none">
      <rect x="2.75" y="2.75" width="14.5" height="14.5" rx="3" fill="var(--wao-bg-card)" stroke="var(--wao-note-save)" stroke-width="1.5" />
      <path d="M3.5 7.5h13M3.5 12.2h13M8 7.5v9" stroke="var(--wao-note-save)" stroke-width="1.35" />
      <rect x="5.2" y="4.7" width="9.6" height="1.4" rx="0.6" fill="var(--wao-note-save)" />
    </svg>
    <!-- 画板：语雀紫色画布图形图标 -->
    <svg v-else-if="kind === 'drawing'" viewBox="0 0 20 20" fill="none">
      <rect x="2.75" y="2.75" width="14.5" height="14.5" rx="3" fill="var(--wao-bg-card)" stroke="var(--wao-area-finance)" stroke-width="1.5" />
      <circle cx="8" cy="8.2" r="2.2" fill="var(--wao-area-finance)" fill-opacity="0.28" stroke="var(--wao-area-finance)" stroke-width="1.3" />
      <rect x="9.6" y="9.4" width="4.8" height="4.8" rx="1.4" fill="var(--wao-area-finance)" />
    </svg>
    <!-- 从模板新建：语雀三色几何形状图标 -->
    <svg v-else-if="kind === 'template'" viewBox="0 0 20 20" fill="none">
      <rect x="3.2" y="3.2" width="7.2" height="7.2" rx="2" fill="var(--wao-warning)" />
      <circle cx="14.2" cy="7.2" r="3.1" fill="var(--wao-primary)" />
      <path d="M9.6 10.6 15.2 16.8a1 1 0 0 1-.74 1.67H4.74a1 1 0 0 1-.74-1.67l4.86-6.2a1 1 0 0 1 1.48 0Z" fill="var(--wao-danger)" />
    </svg>
    <!-- 新建分组：语雀暖棕色双页分组图标 -->
    <svg v-else viewBox="0 0 20 20" fill="none">
      <path d="M4.5 3.5h8.2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4.5a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2Z" fill="var(--wao-bg-card)" stroke="var(--wao-area-family)" stroke-width="1.5" />
      <path d="M14.7 6h1.05a1.5 1.5 0 0 1 1.5 1.5v6.5a1.5 1.5 0 0 1-1.5 1.5H14.7" stroke="var(--wao-area-family)" stroke-width="1.5" stroke-linecap="round" />
      <path d="M5.5 7.5h6M5.5 10.6h4.5M5.5 13.7h5.2" stroke="var(--wao-area-family)" stroke-width="1.35" stroke-linecap="round" />
    </svg>
  </span>
</template>

<style scoped>
.kb-create-icon {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 20px;
  height: 20px;
}
.kb-create-icon svg {
  display: block;
  width: 18px;
  height: 18px;
}
</style>
