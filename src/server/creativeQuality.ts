  // 1B) Break duplicate consecutive compositionTemplate tags & cap glitch to 1 peak hit
  let glitchesSeen = 0;
  for (let i = 0; i < footageIndices.length; i++) {
    const curC = footageIndices[i].c;
    if (curC.transitionIn === 'glitch') {
      glitchesSeen++;
      if (glitchesSeen > 1) {
        curC.transitionIn = 'cut';
        curC.transitionDuration = 0.08;
        curC.transitionTier = 'hard_cut';
        curC.transitionReason = 'refined: capped excessive glitch transition';
        refinementsApplied++;
      }
    }
    if (i > 0) {
      const prevC = footageIndices[i - 1].c;
      if (curC.compositionTemplate && curC.compositionTemplate === prevC.compositionTemplate) {
        curC.compositionTemplate = undefined;
        refinementsApplied++;
      }
    }
  }