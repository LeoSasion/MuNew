// Season 6 panels return null while closed. Their MuSpriteFrame / MuButton
// children request these files on mount. Keep common HUD and window frames
// eager, and leave the other version's preload policy alone.
export const panelSheets = [
  // Empty equipment slots and inventory actions.
  'newui_item_fairy.OZT', 'newui_item_cap.OZT', 'newui_item_wing.OZT',
  'newui_item_weapon(L).OZT', 'newui_item_weapon(R).OZT',
  'newui_item_necklace.OZT', 'newui_item_upper.OZT', 'newui_item_gloves.OZT',
  'newui_item_ring.OZT', 'newui_item_lower.OZT', 'newui_item_boots.OZT',
  'newui_expansion_btn.OZT', 'newui_repair_00.OZT',
  // Vault, trade, shops and the chaos machine.
  'newui_Bt_money01.OZT', 'newui_Bt_money02.OZT',
  'newui_Bt_lock.OZT', 'newui_Bt_lock02.OZT',
  'newui_item_money2.OZT', 'newui_item_money3.OZT',
  'newui_Bt_accept.OZT', 'newui_Bt_mix.OZT',
  'newui_Bt_openshop.OZT', 'newui_Bt_closeshop.OZT',
  // Character sheet and party roster.
  'newui_chainfo_btn_level.OZT', 'newui_chainfo_btn_master.OZT',
  'newui_chainfo_btn_pet.OZT', 'newui_chainfo_btn_quest.OZT',
  'newui_Party_Lifebar01.OZJ', 'newui_Party_Lifebar02.OZJ',
  'newui_Party_X.OZT', 'newui_Party_flag.OZT',
];

// A read of the optional sprite catalog can outlive a warp. Don't start
// downloading the original map if another map owns the screen by then,
// or if the visible minimap has already started its own read.
export function minimapWarmer(
  packed: (path: string) => Promise<string | undefined>,
  warm: (path: string) => Promise<void>
) {
  let active: string | undefined;
  let generation = 0;
  return {
    reset() {
      active = undefined;
      generation++;
    },
    async start(path: string, wanted: () => boolean) {
      if (active === path || !wanted()) return;
      const ticket = ++generation;
      active = path;
      try {
        if (!await packed(path) && generation === ticket && wanted()) await warm(path);
      } finally {
        if (generation === ticket) active = undefined;
      }
    },
  };
}
