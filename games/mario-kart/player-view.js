const PLAYER_LIMIT = 8;

export function playerViewLayout(activeSlots, width, height) {
  const slots = activeSlots.length ? [...activeSlots].slice(0, PLAYER_LIMIT) : [0];
  const count = slots.length;
  const columns = count === 1 ? 1 : count === 2 ? 1 : count <= 4 ? 2 : 3;
  const rows = count === 1 ? 1 : count === 2 ? 2 : count <= 4 ? 2 : count <= 6 ? 2 : 3;
  const cells = count === 8 ? [0, 1, 2, 3, 5, 6, 7, 8] : slots.map((_, i) => i);
  const views = slots.map((slot, i) => {
    const cell = cells[i];
    const column = cell % columns;
    const row = Math.floor(cell / columns);
    const left = Math.floor((column * width) / columns);
    const right = Math.floor(((column + 1) * width) / columns);
    const top = Math.floor((row * height) / rows);
    const bottom = Math.floor(((row + 1) * height) / rows);
    return { slot, cell, column, row, x: left, y: top, width: right - left, height: bottom - top };
  });
  return {
    columns,
    rows,
    views,
    centerCell: count === 8 ? 4 : null,
    width,
    height,
  };
}

export function createPlayerNameplate(THREE, character, slot) {
  const canvas = document.createElement("canvas");
  canvas.height = 180;
  canvas.width = 1024;
  let ctx = canvas.getContext("2d");
  const name = character.name.toUpperCase();
  ctx.font = "900 86px KartMessage, Arial, sans-serif";
  const chipWidth = 122;
  const sidePadding = 24;
  canvas.width = Math.ceil(ctx.measureText(name).width + chipWidth + sidePadding * 3);
  ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const color = new THREE.Color(character.color);
  const tint = `rgba(${Math.round(color.r * 255)},${Math.round(color.g * 255)},${Math.round(color.b * 255)},0.70)`;
  const radius = 24;
  ctx.beginPath();
  ctx.moveTo(radius, 2);
  ctx.lineTo(canvas.width - radius, 2);
  ctx.quadraticCurveTo(canvas.width - 2, 2, canvas.width - 2, radius);
  ctx.lineTo(canvas.width - 2, canvas.height - radius);
  ctx.quadraticCurveTo(canvas.width - 2, canvas.height - 2, canvas.width - radius, canvas.height - 2);
  ctx.lineTo(radius, canvas.height - 2);
  ctx.quadraticCurveTo(2, canvas.height - 2, 2, canvas.height - radius);
  ctx.lineTo(2, radius);
  ctx.quadraticCurveTo(2, 2, radius, 2);
  ctx.closePath();
  ctx.fillStyle = tint;
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = "rgba(255,255,255,0.88)";
  ctx.stroke();

  ctx.fillStyle = "rgba(8,17,35,0.76)";
  ctx.beginPath();
  ctx.roundRect(sidePadding, 24, chipWidth, canvas.height - 48, 15);
  ctx.fill();
  ctx.font = "900 48px KartMessage, Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#fff";
  ctx.fillText(`P${slot + 1}`, sidePadding + chipWidth / 2, canvas.height / 2 + 1);

  const nameX = sidePadding * 2 + chipWidth;
  ctx.font = "900 86px KartMessage, Arial, sans-serif";
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  ctx.lineWidth = 9;
  ctx.strokeStyle = "rgba(12,24,45,0.78)";
  ctx.strokeText(name, nameX, canvas.height / 2 + 4);
  ctx.fillStyle = "#fff";
  ctx.fillText(name, nameX, canvas.height / 2 + 4);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
  });
  const plate = new THREE.Sprite(material);
  plate.name = `player-nameplate-${slot + 1}`;
  plate.position.set(0, 3.15, 0);
  plate.scale.set((canvas.width / canvas.height) * 0.86, 0.86, 1);
  return plate;
}
