#!/usr/bin/env node

import main from './processes/12_add_e_stat_key_codes.js';

main(process.argv)
  .then(() => {
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
