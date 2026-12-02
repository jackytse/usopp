import { createApp } from "vue";
import { createPinia } from "pinia";
import { createRouter, createWebHashHistory } from "vue-router";
import ui from "@nuxt/ui/vue-plugin";
import App from "./App.vue";
import { routes } from "./router";
import "./assets/main.css";

const app = createApp(App);

app.use(createPinia());
app.use(
  createRouter({
    history: createWebHashHistory(),
    routes,
  }),
);
app.use(ui);
app.mount("#app");
