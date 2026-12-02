// `#build/ui` 由 Nuxt UI 的 Vite 插件在运行时生成；这里提供编译期兜底声明。
declare module "#build/ui" {
  export * from "@nuxt/ui";
}
