import * as THREE from 'three';
import type { ConstructionPlan } from './construction';

export class ConstructionPreview {
  private readonly material = new THREE.MeshBasicMaterial({
    color: 0x7ce8c2, transparent: true, opacity: 0.4, depthWrite: false, side: THREE.DoubleSide
  });
  private current?: { key: string; group: THREE.Group; original?: THREE.Object3D; wasVisible?: boolean };

  constructor(private readonly scene: THREE.Scene) {}

  show(plan: ConstructionPlan): void {
    if (this.current?.key === plan.key && this.current.original === plan.original) return;
    this.clear();
    const group = plan.render(this.material);
    group.name = 'construction-preview';
    const wasVisible = plan.original?.visible;
    if (plan.original) plan.original.visible = false;
    this.scene.add(group);
    this.current = { key: plan.key, group, original: plan.original, wasVisible };
  }

  clear(): void {
    if (!this.current) return;
    const { group, original, wasVisible } = this.current;
    if (original && wasVisible !== undefined) original.visible = wasVisible;
    this.scene.remove(group);
    group.traverse(object => { if (object instanceof THREE.Mesh) { object.geometry.dispose(); object.dispose(); } });
    this.current = undefined;
  }
}
