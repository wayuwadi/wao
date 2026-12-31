<template>
  <main class="connections-page">
    <section class="connections-hero">
      <div class="hero-icon" aria-hidden="true"><i class="ri-apps-2-line"></i></div>
      <div>
        <h1>应用 Skill 接入</h1>
        <p>目前还不能连接应用账号，无需进行配置。</p>
      </div>
    </section>

    <section class="connection-card" aria-labelledby="connection-empty-title">
      <div class="empty-icon" aria-hidden="true"><i class="ri-link-unlink-m"></i></div>
      <div class="connection-copy">
        <h2 id="connection-empty-title">外部应用接入尚未开放</h2>
        <p>微信读书、得到等应用仍在规划中，尚无可用的授权入口。</p>
      </div>
    </section>

    <section class="boundary-card">
      <div>
        <h2>应用账号能力与 WAO 工作流包分开管理</h2>
        <p>本页负责外部应用账号能力接入；可下载的 AI 工作流包由 Skill 市场管理。</p>
      </div>
      <RouterLink class="market-link" to="/wao/skills">
        浏览 Skill 市场<i class="ri-arrow-right-line" aria-hidden="true"></i>
      </RouterLink>
    </section>

    <section class="requirements" aria-label="后续接入要求">
      <article>
        <i class="ri-shield-keyhole-line" aria-hidden="true"></i>
        <div>
          <h3>安全授权</h3>
          <p>凭据由服务端保护，可撤销且不会进入页面、日志或 Skill 包。</p>
        </div>
      </article>
      <article>
        <i class="ri-pulse-line" aria-hidden="true"></i>
        <div>
          <h3>真实状态</h3>
          <p>连接、失效和重试都来自提供方真实响应，不以静态状态代替。</p>
        </div>
      </article>
      <article>
        <i class="ri-route-line" aria-hidden="true"></i>
        <div>
          <h3>明确能力</h3>
          <p>每项能力标明读写范围、数据去向和失败后的恢复方式。</p>
        </div>
      </article>
    </section>
  </main>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'
</script>

<style scoped>
.connections-page {
  width: min(1040px, calc(100% - 40px));
  margin: 0 auto;
  padding: 28px 0 56px;
  color: var(--wao-text);
}
.connections-hero {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 20px;
}
.hero-icon {
  width: 48px;
  height: 48px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-2);
  font-size: var(--wao-font-title);
}
h1,
h2,
h3,
p {
  margin-top: 0;
}
h1 {
  margin-bottom: 4px;
  font-size: var(--wao-font-title);
  letter-spacing: -0.4px;
}
.connections-hero p,
.boundary-card p,
.connection-copy p {
  margin-bottom: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.65;
}
.connection-card,
.boundary-card,
.requirements article {
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
}
.connection-card {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  border-radius: var(--wao-radius-card);
  padding: 22px 24px;
}
.empty-icon {
  width: 42px;
  height: 42px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-title);
}
.connection-copy {
  min-width: 0;
}
.connection-card h2 {
  margin-bottom: 6px;
  font-size: var(--wao-font-card-title);
}
.boundary-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  margin-top: 14px;
  padding: 20px 24px;
  border-radius: var(--wao-radius-card);
}
.boundary-card h2 {
  margin-bottom: 6px;
  font-size: var(--wao-font-card-title);
}
.market-link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  min-height: 40px;
  padding: 0 16px;
  border-radius: var(--wao-radius-nav);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-help);
  font-weight: 600;
  text-decoration: none;
}
.market-link:hover {
  color: var(--wao-on-primary);
  text-decoration: none;
  background: var(--wao-primary-hover);
}
.requirements {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  margin-top: 14px;
}
.requirements article {
  display: flex;
  gap: 12px;
  padding: 18px;
  border-radius: var(--wao-radius-card);
}
.requirements article > i {
  color: var(--wao-text-2);
  font-size: var(--wao-font-title);
}
.requirements h3 {
  margin-bottom: 6px;
  font-size: var(--wao-font-body);
}
.requirements p {
  margin-bottom: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.6;
}
@media (max-width: 760px) {
  .connections-page {
    width: calc(100% - 24px);
    padding: 20px 0 40px;
  }
  .connections-hero {
    align-items: flex-start;
  }
  .hero-icon {
    width: 42px;
    height: 42px;
    border-radius: var(--wao-radius-nav);
    font-size: var(--wao-font-title);
  }
  h1 {
    font-size: var(--wao-font-title);
  }
  .connection-card {
    padding: 18px;
  }
  .boundary-card {
    align-items: flex-start;
    flex-direction: column;
    padding: 18px;
  }
  .requirements {
    grid-template-columns: 1fr;
  }
}
</style>
