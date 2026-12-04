export const SONOMA_SCRIPTED_OPENING = Object.freeze({
  text: "Hi, I'm Ms. Sonoma. Take a moment to get comfortable. We have something interesting to work on together today.",
  async load() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const response = await fetch('/audio/sonoma-opening-v1.mp3', { cache: 'force-cache', signal: controller.signal });
      if (!response.ok) return null;
      const clip = await response.blob();
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(clip);
      });
    } catch { return null; } finally { clearTimeout(timer); }
  },
});
