import {Prisma} from '@prisma/client';

export const realTradeLedgerExclusion:Prisma.LedgerTransactionWhereInput={
	NOT:[
		{reference:{startsWith:'TRADE:',mode:'insensitive'}},
		{reference:{startsWith:'REAL:SIMULATED_TRADE:',mode:'insensitive'}},
		{reference:{startsWith:'REAL:POSITION_CLOSE',mode:'insensitive'}},
		{reference:{startsWith:'REAL:LEGACY_POSITION_CLOSE:',mode:'insensitive'}},
		{reference:{startsWith:'REAL:BTC:CONVERSION:',mode:'insensitive'}},
	],
};
