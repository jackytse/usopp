import type { RouteRecordRaw } from "vue-router";

// 单窗口单页应用：路由仅作为 Nuxt UI Vue 插件所需的基础设施。
export const routes: RouteRecordRaw[] = [
  {
    path: "/",
    name: "workspace",
    component: { template: "<div />" },
  },
  {
    path: "/:pathMatch(.*)*",
    redirect: "/",
  },
];
