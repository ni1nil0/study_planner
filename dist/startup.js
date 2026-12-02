window.addEventListener('error', (event) => {
  const status = document.getElementById('startup-status');
  if (!status || status.hidden) return;
  const script = event.target?.tagName === 'SCRIPT' ? event.target.getAttribute('src') : '';
  if (script || event.message) {
    status.textContent = 'Study Planner could not start. ' + (script ? 'Could not load ' + script + '.' : event.message);
  }
}, true);
