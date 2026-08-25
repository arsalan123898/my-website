document.addEventListener('DOMContentLoaded', async () => {
  const gallery = document.querySelector('.gallery');
  if (!gallery) return;
  const category = gallery.dataset.category || '';
  try {
    const response = await fetch(`/api/images${category ? `?category=${category}` : ''}`);
    const result = await response.json();
    result.images.forEach(image => {
      const card = document.createElement('article');
      card.className = 'vehicle-card';
      card.innerHTML = `<a href="${image.url}" download><img src="${image.url}" alt="${image.title}"></a><div class="card-content"><h2>${image.title}</h2><a class="download-button" href="${image.url}" download>دانلود تصویر</a></div>`;
      gallery.prepend(card);
    });
  } catch (error) { console.warn('گالری پویا در دسترس نیست.'); }
});
