export type TouchActions = {
  setKey: (code: string, down: boolean) => void;
  look: (dx: number, dy: number) => void;
  selectTool: (index: number) => void;
  build: () => void;
  toggleFlight: () => void;
  toggleShadows: () => void;
  skipHour: () => void;
  exit: () => void;
};

export const TOOL_LABELS = ['Slab', 'Wall', 'Door', 'Window', 'Floor', 'Stairs'];
const STICK_RADIUS = 52;
const DEAD_ZONE = 0.28;
const LOOK_SPEED = 2.2;

// Coarse pointer means a phone or tablet; `?touch=1` forces the touch interface for testing.
export function isTouchDevice(): boolean {
  return new URLSearchParams(location.search).get('touch') === '1' || window.matchMedia('(pointer: coarse)').matches;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function actionButton(label: string, className: string, onTap: () => void): HTMLButtonElement {
  const button = element('button', className, label);
  button.type = 'button';
  button.addEventListener('click', onTap);
  return button;
}

function holdButton(label: string, className: string, hold: (down: boolean) => void): HTMLButtonElement {
  const button = element('button', className, label);
  button.type = 'button';
  const release = () => { button.classList.remove('held'); hold(false); };
  button.addEventListener('pointerdown', event => {
    button.setPointerCapture(event.pointerId);
    button.classList.add('held');
    hold(true);
  });
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  return button;
}

// Left thumb: virtual stick mapped onto the same W/A/S/D keys the keyboard uses. Right thumb: drag the view to look.
export function createTouchControls(host: HTMLElement, surface: HTMLElement, actions: TouchActions): { setTool: (index: number) => void } {
  const root = element('div', 'touch-ui');
  root.addEventListener('contextmenu', event => event.preventDefault());

  const toolbar = element('div', 'touch-tools');
  const tools = TOOL_LABELS.map((label, index) => actionButton(label, 'touch-tool', () => actions.selectTool(index)));
  toolbar.append(...tools,
    actionButton('Shadows', 'touch-tool touch-util', actions.toggleShadows),
    actionButton('+1 h', 'touch-tool touch-util', actions.skipHour),
    actionButton('Exit', 'touch-tool touch-util', actions.exit));

  const stick = element('div', 'touch-stick');
  const knob = element('div', 'touch-knob');
  stick.append(knob);
  let stickPointer: number | undefined;
  const pressed = new Set<string>();
  const setDirection = (code: string, down: boolean) => {
    if (down === pressed.has(code)) return;
    if (down) pressed.add(code); else pressed.delete(code);
    actions.setKey(code, down);
  };
  const moveStick = (event: PointerEvent) => {
    const box = stick.getBoundingClientRect();
    let dx = event.clientX - (box.left + box.width / 2), dy = event.clientY - (box.top + box.height / 2);
    const length = Math.hypot(dx, dy);
    if (length > STICK_RADIUS) { dx *= STICK_RADIUS / length; dy *= STICK_RADIUS / length; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    const x = dx / STICK_RADIUS, y = dy / STICK_RADIUS;
    setDirection('KeyW', y < -DEAD_ZONE);
    setDirection('KeyS', y > DEAD_ZONE);
    setDirection('KeyA', x < -DEAD_ZONE);
    setDirection('KeyD', x > DEAD_ZONE);
  };
  const releaseStick = () => {
    stickPointer = undefined;
    knob.style.transform = '';
    for (const code of [...pressed]) setDirection(code, false);
  };
  stick.addEventListener('pointerdown', event => {
    if (stickPointer !== undefined) return;
    stickPointer = event.pointerId;
    stick.setPointerCapture(event.pointerId);
    moveStick(event);
  });
  stick.addEventListener('pointermove', event => { if (event.pointerId === stickPointer) moveStick(event); });
  stick.addEventListener('pointerup', event => { if (event.pointerId === stickPointer) releaseStick(); });
  stick.addEventListener('pointercancel', event => { if (event.pointerId === stickPointer) releaseStick(); });

  const buttons = element('div', 'touch-buttons');
  buttons.append(
    holdButton('▲', 'touch-fly touch-round', down => actions.setKey('ArrowUp', down)),
    actionButton('Fly', 'touch-round', actions.toggleFlight),
    holdButton('▼', 'touch-fly touch-round', down => actions.setKey('ArrowDown', down)),
    actionButton('Build', 'touch-build', actions.build));

  root.append(toolbar, stick, buttons);
  host.append(root);

  let lookPointer: { id: number; x: number; y: number } | undefined;
  surface.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || lookPointer) return;
    lookPointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    surface.setPointerCapture(event.pointerId);
  });
  surface.addEventListener('pointermove', event => {
    if (!lookPointer || event.pointerId !== lookPointer.id) return;
    actions.look((event.clientX - lookPointer.x) * LOOK_SPEED, (event.clientY - lookPointer.y) * LOOK_SPEED);
    lookPointer.x = event.clientX;
    lookPointer.y = event.clientY;
  });
  const endLook = (event: PointerEvent) => { if (lookPointer?.id === event.pointerId) lookPointer = undefined; };
  surface.addEventListener('pointerup', endLook);
  surface.addEventListener('pointercancel', endLook);

  return {
    setTool: index => tools.forEach((button, i) => button.classList.toggle('active', i === index))
  };
}
