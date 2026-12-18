---
title: psql over WebSockets
layout: page
sidebar: false
footer: false
---

<script setup>
import { defineClientComponent } from 'vitepress'

const PsqlPlayground = defineClientComponent(() => {
  return import('./PsqlPlayground.vue')
})
</script>

<ClientOnly>
  <PsqlPlayground />
</ClientOnly>
