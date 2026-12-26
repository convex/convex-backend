// Menus fade and slide in and out, so a size or visibility check made right
// after one opens or closes would see it mid-animation.
const style = document.createElement("style");
style.textContent =
  ".animate-menuIn { animation: none !important; transition: none !important; }";
document.head.appendChild(style);
