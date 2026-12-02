'use strict';

// Render terminates HTTPS at its edge and forwards plain HTTP to the service.
process.env.HTTP = '1';
process.env.NO_OPEN = '1';

require('../server');
