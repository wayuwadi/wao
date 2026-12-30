<script setup lang="ts">
import { ref } from 'vue'
import { GALLERY_DETAILS, type BentoDetailItem } from '@/data/introLanding'

const emit = defineEmits<{
  inspect: [item: BentoDetailItem]
}>()

const trackRef = ref<HTMLDivElement | null>(null)
const currentCardIdx = ref(1)

function scrollGallery(delta: number) {
  const track = trackRef.value
  if (!track) return
  track.scrollBy({ left: delta, behavior: 'smooth' })
}

function onTrackScroll() {
  const track = trackRef.value
  if (!track) return
  const cardWidth = 328
  const idx = Math.min(
    GALLERY_DETAILS.length,
    Math.max(1, Math.round(track.scrollLeft / cardWidth) + 1),
  )
  currentCardIdx.value = idx
}
</script>

<template>
  <div class="gallery-wrap" data-testid="intro-details-gallery">
    <div class="gallery-bar">
      <span class="gallery-counter wao-mono">
        {{ String(currentCardIdx).padStart(2, '0') }} /
        {{ String(GALLERY_DETAILS.length).padStart(2, '0') }}
      </span>
      <div class="gallery-controls">
        <button
          type="button"
          class="gal-btn"
          data-testid="gallery-prev-btn"
          aria-label="上一组细节卡片"
          @click="scrollGallery(-340)"
        >
          ←
        </button>
        <button
          type="button"
          class="gal-btn"
          data-testid="gallery-next-btn"
          aria-label="下一组细节卡片"
          @click="scrollGallery(340)"
        >
          →
        </button>
      </div>
    </div>

    <div
      ref="trackRef"
      class="gallery-track"
      data-testid="gallery-track"
      @scroll.passive="onTrackScroll"
    >
      <button
        v-for="item in GALLERY_DETAILS"
        :key="item.id"
        type="button"
        class="gal-card"
        :data-testid="`gallery-card-${item.id}`"
        @click="emit('inspect', item)"
      >
        <div class="gal-top">
          <div class="gal-head">
            <span class="gal-idx wao-mono">{{ item.indexLabel }}</span>
            <span class="gal-badge">{{ item.tileBadge }}</span>
          </div>
          <h3 class="gal-title">{{ item.title }}</h3>
          <p class="gal-desc">{{ item.shortDesc }}</p>
        </div>

        <div class="gal-bottom">
          <span class="gal-foot wao-mono">{{ item.footTag }}</span>
          <span class="gal-inspect">检视 ↗</span>
        </div>
      </button>
    </div>
  </div>
</template>

<style scoped>
.gallery-wrap {
  margin-top: 26px;
  width: 100%;
  max-width: 1020px;
}

.gallery-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.gallery-counter {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
}

.gallery-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.gal-btn {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface);
  color: var(--wao-intro-text);
  cursor: pointer;
  font-size: var(--wao-intro-text-md);
  display: grid;
  place-items: center;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease,
    color 0.2s ease;
}

.gal-btn:hover {
  background: var(--wao-intro-seg-active-bg);
  border-color: var(--wao-intro-seg-active-bg);
  color: var(--wao-intro-seg-active-fg);
}

.gallery-track {
  display: flex;
  gap: 16px;
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  padding: 4px 2px 14px;
  scrollbar-width: none;
}

.gallery-track::-webkit-scrollbar {
  display: none;
}

.gal-card {
  flex: 0 0 310px;
  scroll-snap-align: start;
  border-radius: var(--wao-intro-radius-lg);
  background: var(--wao-intro-bg-elev);
  border: 1px solid var(--wao-intro-border-strong);
  box-shadow: var(--wao-intro-shadow-card);
  backdrop-filter: blur(16px);
  padding: 22px;
  min-height: 236px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 16px;
  text-align: left;
  cursor: pointer;
  color: var(--wao-intro-text);
  transition:
    transform 0.24s cubic-bezier(0.22, 1, 0.36, 1),
    border-color 0.22s ease;
}

.gal-card:hover {
  transform: translateY(-4px);
  border-color: var(--wao-intro-border-hover);
}

.gal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.gal-idx {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-brand-text);
  letter-spacing: 0.08em;
  font-weight: 600;
}

.gal-badge {
  font-size: var(--wao-intro-text-2xs);
  padding: 2px 8px;
  border-radius: var(--wao-intro-radius-pill);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text-2);
  font-weight: 600;
}

.gal-title {
  margin: 12px 0 8px;
  font-size: var(--wao-intro-text-lg);
  font-weight: 700;
  color: var(--wao-intro-text);
  line-height: 1.35;
}

.gal-desc {
  margin: 0;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text-2);
  line-height: 1.65;
}

.gal-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--wao-intro-border);
}

.gal-foot {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-accent);
}

.gal-inspect {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-brand-text);
  font-weight: 600;
  white-space: nowrap;
}

@media (max-width: 640px) {
  .gal-card {
    flex: 0 0 280px;
    padding: 18px;
    min-height: 220px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .gal-card {
    transition: none;
  }
}
</style>
