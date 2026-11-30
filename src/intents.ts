/** L'intent privilégié « Message Content » est-il actif ? (nécessaire au salon de requêtes) */
let enabled = false;

export function setMessageContentEnabled(on: boolean): void {
  enabled = on;
}

export function messageContentEnabled(): boolean {
  return enabled;
}
