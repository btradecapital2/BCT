import {randomUUID} from 'node:crypto';
import {db} from './db';
import {balance,ensureSystemAccount,ensureUserLedger,postDoubleEntry,roundUsdAmount} from './ledger';
import {AccountMode,NotificationType,OrderSide,OrderStatus,OrderType,Prisma} from '@prisma/client';
import {createNotification} from '@/lib/notifications';
import {assertFreshQuote,assertMinimumUsdNotional,assertSellableQuantity,averageEntryPrice,realizedSpotPnl} from '@/lib/trading-policy';
import {getDemoAiConfig} from '@/lib/demo-ai-config';
import {lockWalletCurrencies} from '@/lib/real-wallet-reservations';
import {LEGACY_EXTERNAL_PROVIDER} from '@/lib/bitcoin-funding';
import {getServerConfiguration} from '@/lib/config/env';
import {getMarketAssetForTradingSymbol,isExternalMarketDataSource} from '@/lib/live-market';
import {getAdditionalMarketProviderKeys,getMarketQuoteWithFallback} from '@/lib/market-data-service';
import {isIsolatedTwelveDataMockEnvironment} from '@/lib/market-data/provider-manager';

export type PlaceOrderInput={instrumentId:string;side:OrderSide;type:OrderType;quantity:number;price?:number;stopPrice?:number;expectedPrice:number;observedAt:string};

export type ValidatedExecutionQuote={price:number;updatedAt:string;source:string};

function assertExternalExecutionQuote(quote:ValidatedExecutionQuote){
 if(!isExternalMarketDataSource(quote.source))throw new Error('MARKET_QUOTE_UNAVAILABLE');
 assertFreshQuote(quote.updatedAt);
 if(!Number.isFinite(quote.price)||quote.price<=0)throw new Error('MARKET_QUOTE_UNAVAILABLE');
}

function assertExecutableTopOfBook(quote:{price:number;bid?:number|null;ask?:number|null}){
 const bid=quote.bid;
 const ask=quote.ask;
 if(bid===null||bid===undefined||ask===null||ask===undefined||
 !Number.isFinite(bid)||!Number.isFinite(ask)||bid<=0||ask<=0||ask<bid){
  throw new Error('MARKET_QUOTE_UNAVAILABLE');
 }
}

function assertExecutionQuote(quote:ValidatedExecutionQuote){
 assertExternalExecutionQuote(quote);
}

function assertOrderQuoteMatchesInput(input:PlaceOrderInput,quote:ValidatedExecutionQuote){
 assertFreshQuote(input.observedAt);
 assertExecutionQuote(quote);
 if(!new Prisma.Decimal(input.expectedPrice).equals(new Prisma.Decimal(quote.price))||
  Math.abs(Date.parse(input.observedAt)-Date.parse(quote.updatedAt))>5_000){
  throw new Error('STALE_MARKET_QUOTE');
 }
}

function assertDemoOrderQuoteMatchesInput(input:PlaceOrderInput,quote:ValidatedExecutionQuote){
 assertFreshQuote(input.observedAt);
 if(!Number.isFinite(quote.price)||quote.price<=0)throw new Error('MARKET_QUOTE_UNAVAILABLE');
 if(!new Prisma.Decimal(input.expectedPrice).equals(new Prisma.Decimal(quote.price))||
  Math.abs(Date.parse(input.observedAt)-Date.parse(quote.updatedAt))>5_000){
  throw new Error('STALE_MARKET_QUOTE');
 }
}

/** Resolve market data for DEMO pricing. Execution itself remains entirely internal. */
export async function resolveExecutionQuote(symbol:string,side?:OrderSide,isolatedFixturePrice?:number,observedAt?:string):Promise<ValidatedExecutionQuote>{
 if(isIsolatedTwelveDataMockEnvironment()&&Number.isFinite(isolatedFixturePrice)&&Number(isolatedFixturePrice)>0){
  const quote={price:Number(isolatedFixturePrice),bid:Number(isolatedFixturePrice),ask:Number(isolatedFixturePrice),updatedAt:observedAt&&Number.isFinite(Date.parse(observedAt))?observedAt:new Date().toISOString(),source:'Twelve Data'};
  assertExternalExecutionQuote(quote);
  return quote;
 }
 const asset=getMarketAssetForTradingSymbol(symbol);
 if(!asset)throw new Error('MARKET_QUOTE_UNAVAILABLE');
 const providers=getAdditionalMarketProviderKeys(getServerConfiguration().marketData);
 const marketQuote=await getMarketQuoteWithFallback(asset,providers,{requireExecutable:true});
 if(!marketQuote||!isExternalMarketDataSource(marketQuote.source))throw new Error('MARKET_QUOTE_UNAVAILABLE');
 if(marketQuote.asset.id!==asset.id||marketQuote.asset.ticker!==asset.ticker)throw new Error('MARKET_QUOTE_UNAVAILABLE');
 if(asset.type==='STOCK'&&marketQuote.providerFeed?.toLowerCase()==='iex')throw new Error('MARKET_QUOTE_UNAVAILABLE');
 if(marketQuote.source==='Alpaca'&&asset.type==='STOCK'&&marketQuote.providerFeed?.toLowerCase()!=='sip'){
  throw new Error('MARKET_QUOTE_UNAVAILABLE');
 }
 if(marketQuote.isStale)throw new Error('STALE_MARKET_QUOTE');
 assertExecutableTopOfBook(marketQuote);
 const sidePrice=side===OrderSide.BUY?marketQuote.ask:side===OrderSide.SELL?marketQuote.bid:undefined;
 const quote={price:sidePrice??marketQuote.price,updatedAt:marketQuote.updatedAt,source:marketQuote.source};
 assertExternalExecutionQuote(quote);
 return quote;
}

export async function resolveDemoExecutionQuote(symbol:string,side?:OrderSide,isolatedFixturePrice?:number,observedAt?:string):Promise<ValidatedExecutionQuote>{
 const quote=await resolveExecutionQuote(symbol,side,isolatedFixturePrice,observedAt);
 return {...quote,source:'BtradeCapital Internal'};
}

function executable(type:OrderType,side:OrderSide,market:number,price?:number,stopPrice?:number){
 if(type===OrderType.MARKET)return true;
 if(type===OrderType.LIMIT)return price!==undefined&&(side===OrderSide.BUY?market<=price:market>=price);
 return stopPrice!==undefined&&(side===OrderSide.BUY?market>=stopPrice:market<=stopPrice);
}

export function matchesOrder(order:Awaited<ReturnType<typeof db.order.findUnique>>|null,userId:string,accountMode:AccountMode,input:PlaceOrderInput){
 return !!order&&order.userId===userId&&order.accountMode===accountMode&&order.instrumentId===input.instrumentId&&order.side===input.side&&order.type===input.type&&order.quantity.equals(input.quantity)&&((order.price===null&&input.price===undefined)||(!!order.price&&order.price.equals(input.price||0)))&&((order.stopPrice===null&&input.stopPrice===undefined)||(!!order.stopPrice&&order.stopPrice.equals(input.stopPrice||0)));
}

export async function executeOrderTx(tx:Prisma.TransactionClient,orderId:string,quote:ValidatedExecutionQuote){
 const order=await tx.order.findUnique({where:{id:orderId},include:{instrument:true}});
 if(!order||order.status!==OrderStatus.OPEN)throw new Error('ORDER_NOT_OPEN');
 if(order.providerName===LEGACY_EXTERNAL_PROVIDER)throw new Error('EXTERNAL_PROVIDER_ORDER');
 if(order.accountMode!==AccountMode.DEMO)throw new Error('ORDER_ACCOUNT_UNAVAILABLE');
 const quantity=order.quantity.minus(order.filledQuantity); if(quantity.lte(0))throw new Error('ORDER_FILLED');
 assertFreshQuote(quote.updatedAt);
 if(!Number.isFinite(quote.price)||quote.price<=0)throw new Error('MARKET_QUOTE_UNAVAILABLE');
 const settlementCurrency=(order.settlementCurrency||order.instrument.quoteAsset).toUpperCase();
 const baseCurrency=order.instrument.baseAsset.toUpperCase();
 await lockWalletCurrencies(tx,order.userId,order.accountMode,[settlementCurrency,baseCurrency]);
 let fillPrice=new Prisma.Decimal(quote.price);
 if(fillPrice.lte(0))throw new Error('INVALID_PRICE');
 const config=getDemoAiConfig();
 const marketCostBps=config.slippageBps+config.spreadBps/2;
 const factor=new Prisma.Decimal(marketCostBps).div(10_000);
 fillPrice=fillPrice.mul(order.side===OrderSide.BUY?new Prisma.Decimal(1).plus(factor):new Prisma.Decimal(1).minus(factor)).toDecimalPlaces(10,Prisma.Decimal.ROUND_HALF_UP);
 if(fillPrice.lte(0))throw new Error('INVALID_PRICE');
 const notional=roundUsdAmount(fillPrice.mul(quantity));
 const configuredDemoFee=new Prisma.Decimal(getDemoAiConfig().feeRate);
 const feeRate=Prisma.Decimal.max(order.instrument.takerFee,configuredDemoFee);
 const fee=roundUsdAmount(notional.mul(feeRate));
 const userAcct=await ensureUserLedger(tx,order.userId,order.accountMode);
 const fees=await ensureSystemAccount(tx,`SYSTEM:${order.accountMode}:FEES`,'Demo trading fees','USD',order.accountMode);
 const clearing=await ensureSystemAccount(tx,`SYSTEM:${order.accountMode}:CLEARING`,'Demo spot clearing','USD',order.accountMode);
 const existing=await tx.position.findFirst({where:{userId:order.userId,instrumentId:order.instrumentId,accountMode:order.accountMode,status:'OPEN',side:OrderSide.BUY}});
 if(order.side===OrderSide.BUY){
  const [ledgerBalance,pendingWithdrawals]=await Promise.all([
   balance(tx,userAcct.id),
   tx.fundingRequest.aggregate({where:{userId:order.userId,accountMode:order.accountMode,currency:userAcct.currency,type:'WITHDRAWAL',status:{in:['PENDING','PENDING_REVIEW','APPROVED','PROCESSING']}},_sum:{amount:true}}),
  ]);
  const available=ledgerBalance.minus(pendingWithdrawals._sum.amount??new Prisma.Decimal(0));
  if(available.lt(notional.plus(fee)))throw new Error('INSUFFICIENT_SIMULATED_BALANCE');
  await postDoubleEntry(tx,{reference:`TRADE:BUY:${order.id}`,description:`Demo purchase of ${order.instrument.symbol}`,debitAccountId:userAcct.id,creditAccountId:clearing.id,amount:notional});
  if(fee.gt(0))await postDoubleEntry(tx,{reference:`TRADE:FEE:${order.id}`,description:`Demo ${order.instrument.symbol} trading fee`,debitAccountId:userAcct.id,creditAccountId:fees.id,amount:fee});
  if(existing){
   const average=averageEntryPrice(existing.quantity,existing.entryPrice,quantity,fillPrice,fee);
   await tx.position.update({where:{id:existing.id},data:{quantity:{increment:quantity},entryPrice:average,margin:{increment:notional.plus(fee)},leverage:1}});
  }else{
   const entry=averageEntryPrice(new Prisma.Decimal(0),new Prisma.Decimal(0),quantity,fillPrice,fee);
   await tx.position.create({data:{userId:order.userId,instrumentId:order.instrumentId,accountMode:order.accountMode,side:OrderSide.BUY,quantity,entryPrice:entry,leverage:1,margin:notional.plus(fee)}});
  }
 }else{
  if(!existing)throw new Error('INSUFFICIENT_POSITION');
  const reserved=await tx.order.aggregate({where:{userId:order.userId,instrumentId:order.instrumentId,accountMode:order.accountMode,side:OrderSide.SELL,status:OrderStatus.OPEN,id:{not:order.id}},_sum:{quantity:true}});
  assertSellableQuantity(existing.quantity,reserved._sum.quantity??new Prisma.Decimal(0),quantity);
  const pnl=realizedSpotPnl(existing.entryPrice,fillPrice,quantity,fee);
  await postDoubleEntry(tx,{reference:`TRADE:SELL:${order.id}`,description:`Demo sale of ${order.instrument.symbol}`,debitAccountId:clearing.id,creditAccountId:userAcct.id,amount:notional});
  if(fee.gt(0))await postDoubleEntry(tx,{reference:`TRADE:FEE:${order.id}`,description:`Demo ${order.instrument.symbol} trading fee`,debitAccountId:userAcct.id,creditAccountId:fees.id,amount:fee});
  const remaining=existing.quantity.minus(quantity);
  const basisReduction=existing.margin.mul(quantity).div(existing.quantity);
  await tx.position.update({where:{id:existing.id},data:remaining.isZero()?{status:'CLOSED',closedAt:new Date(),margin:0,realizedPnl:{increment:pnl}}:{quantity:remaining,margin:existing.margin.minus(basisReduction),realizedPnl:{increment:pnl}}});
 }
 await tx.execution.create({data:{orderId:order.id,accountMode:order.accountMode,quantity,price:fillPrice,fee}});
 const updated=await tx.order.update({where:{id:order.id},data:{filledQuantity:{increment:quantity},averageFillPrice:fillPrice,fee:{increment:fee},status:OrderStatus.FILLED},include:{executions:true,instrument:true}});
 await tx.auditLog.create({data:{actorId:order.userId,action:`DEMO_ORDER_${order.side}_FILLED`,entity:'ORDER',entityId:order.id,metadata:{oldState:OrderStatus.OPEN,newState:OrderStatus.FILLED,accountMode:AccountMode.DEMO,simulated:true,executionProvider:'AUREVIA_INTERNAL',marketDataProvider:quote.source,marketQuoteTimestamp:quote.updatedAt,marketQuotePrice:quote.price,instrument:order.instrument.symbol,quantity:quantity.toString(),fillPrice:fillPrice.toString(),fee:fee.toString()}}});
 await createNotification(tx,{userId:order.userId,type:NotificationType.TRADE,title:`${order.accountMode} order filled`,message:`Your ${order.side.toLowerCase()} order for ${order.instrument.symbol} filled ${quantity.toString()} at ${fillPrice.toString()} in the internal paper-trading environment.`,dedupeKey:`order:${order.id}:filled`,relatedEntity:'ORDER',relatedId:order.id,actionUrl:'/trade'});
 return updated;
}

export async function executeRealOrderTx(_tx:Prisma.TransactionClient,_orderId:string,_quote:ValidatedExecutionQuote,_fillQuantity?:Prisma.Decimal,_specificPositionId?:string):Promise<never>{
 throw new Error('REAL_EXECUTION_UNAVAILABLE');
}

export async function placeRealOrder(_userId:string,_input:PlaceOrderInput,_idempotencyKey:string,_options:{requireExpectedPriceMatch?:boolean;validatedQuote?:ValidatedExecutionQuote}={}):Promise<never>{
 throw new Error('REAL_EXECUTION_UNAVAILABLE');
}

export async function closeSimulatedPositionTx(tx:Prisma.TransactionClient,userId:string,positionId:string,actorId=userId,accountMode?:AccountMode,validatedQuote?:ValidatedExecutionQuote){
 const position=await tx.position.findFirst({where:{id:positionId,userId,status:'OPEN',...(accountMode?{accountMode}:{})},include:{instrument:true}});
 if(!position)throw new Error('POSITION_NOT_FOUND');
 if(position.providerName===LEGACY_EXTERNAL_PROVIDER)throw new Error('PROVIDER_POSITION_REQUIRES_PROVIDER_ORDER');
 if(position.accountMode!==AccountMode.DEMO)throw new Error('REAL_EXECUTION_UNAVAILABLE');
 const quote=validatedQuote??await resolveDemoExecutionQuote(
  position.instrument.symbol,
  position.side===OrderSide.BUY?OrderSide.SELL:OrderSide.BUY,
  Number(position.instrument.price),
 );
 assertExecutionQuote(quote);
 const price=new Prisma.Decimal(quote.price);
 const userAccount=await ensureUserLedger(tx,userId,position.accountMode);
 let pnl:Prisma.Decimal;
 let fee=new Prisma.Decimal(0);
 if(position.side===OrderSide.BUY){
  const quantity=position.quantity;
  const proceeds=roundUsdAmount(price.mul(quantity));
  fee=roundUsdAmount(proceeds.mul(position.instrument.takerFee));
  const clearing=await ensureSystemAccount(tx,`SYSTEM:${position.accountMode}:CLEARING`,'Demo spot clearing','USD',position.accountMode);
  const fees=await ensureSystemAccount(tx,`SYSTEM:${position.accountMode}:FEES`,'Demo trading fees','USD',position.accountMode);
  await postDoubleEntry(tx,{reference:`${position.accountMode}:POSITION_CLOSE:${position.id}`,description:`Demo sale of ${position.instrument.symbol}`,debitAccountId:clearing.id,creditAccountId:userAccount.id,amount:proceeds});
  if(fee.gt(0))await postDoubleEntry(tx,{reference:`${position.accountMode}:POSITION_CLOSE_FEE:${position.id}`,description:`Demo ${position.instrument.symbol} closing fee`,debitAccountId:userAccount.id,creditAccountId:fees.id,amount:fee});
  pnl=realizedSpotPnl(position.entryPrice,price,quantity,fee);
 }else{
  const clearing=await ensureSystemAccount(tx,`SYSTEM:${position.accountMode}:CLEARING`,'Demo clearing','USD',position.accountMode);
  pnl=position.entryPrice.minus(price).mul(position.quantity);
  const settlement=position.margin.plus(pnl);
  if(settlement.lte(0))throw new Error('POSITION_LIQUIDATED');
  await postDoubleEntry(tx,{reference:`${position.accountMode}:LEGACY_POSITION_CLOSE:${position.id}`,description:'Demo legacy position close',debitAccountId:clearing.id,creditAccountId:userAccount.id,amount:settlement});
 }
 const closingOrder=await tx.order.create({data:{
  userId,
  instrumentId:position.instrumentId,
  accountMode:position.accountMode,
  side:position.side===OrderSide.BUY?OrderSide.SELL:OrderSide.BUY,
  type:OrderType.MARKET,
  status:OrderStatus.FILLED,
  quantity:position.quantity,
  filledQuantity:position.quantity,
  averageFillPrice:price,
  fee,
  idempotencyKey:`POSITION_CLOSE:${position.id}:${randomUUID()}`,
 }});
 await tx.execution.create({data:{orderId:closingOrder.id,accountMode:position.accountMode,quantity:position.quantity,price,fee}});
 const closed=await tx.position.update({where:{id:position.id},data:{status:'CLOSED',closedAt:new Date(),margin:0,realizedPnl:{increment:pnl}}});
 await tx.auditLog.create({data:{actorId,action:`DEMO_SIMULATED_POSITION_${actorId===userId?'CLOSED':'ADMIN_CLOSED'}`,entity:'POSITION',entityId:position.id,metadata:{accountMode:AccountMode.DEMO,simulated:true,symbol:position.instrument.symbol,quantity:position.quantity.toString(),exitPrice:price.toString(),executionProvider:'AUREVIA_INTERNAL',marketDataProvider:quote.source,marketQuoteTimestamp:quote.updatedAt,realizedPnl:pnl.toString(),closingOrderId:closingOrder.id}}});
 await tx.auditLog.create({data:{actorId,action:`DEMO_ORDER_${closingOrder.side}_FILLED`,entity:'ORDER',entityId:closingOrder.id,metadata:{oldState:OrderStatus.OPEN,newState:OrderStatus.FILLED,accountMode:AccountMode.DEMO,simulated:true,positionId:position.id,instrument:position.instrument.symbol,quantity:position.quantity.toString(),fillPrice:price.toString(),marketDataProvider:quote.source,marketQuoteTimestamp:quote.updatedAt,fee:fee.toString()}}});
 await createNotification(tx,{userId,type:NotificationType.TRADE,title:'DEMO position closed',message:`Your ${position.instrument.symbol} position was closed by an internal DEMO ${closingOrder.side.toLowerCase()} order. No external order was placed.`,dedupeKey:`order:${closingOrder.id}:filled`,relatedEntity:'ORDER',relatedId:closingOrder.id,actionUrl:'/trade'});
 return closed;
}

export async function placeOrder(userId:string,accountMode:AccountMode,input:PlaceOrderInput,idempotencyKey:string){
 if(accountMode===AccountMode.REAL)throw new Error('REAL_EXECUTION_UNAVAILABLE');
 if(!Number.isFinite(input.quantity)||input.quantity<=0||input.quantity>1_000_000_000)throw new Error('INVALID_QUANTITY');
 if(!Number.isFinite(input.expectedPrice)||input.expectedPrice<=0)throw new Error('INVALID_PRICE');
 if(input.type===OrderType.LIMIT&&(!Number.isFinite(input.price)||Number(input.price)<=0))throw new Error('LIMIT_PRICE_REQUIRED');
 if(input.type===OrderType.STOP&&(!Number.isFinite(input.stopPrice)||Number(input.stopPrice)<=0))throw new Error('STOP_PRICE_REQUIRED');
 const priorOrder=await db.order.findUnique({where:{idempotencyKey},include:{executions:true,instrument:true}});
 if(priorOrder){
  if(!matchesOrder(priorOrder,userId,accountMode,input))throw new Error('IDEMPOTENCY_KEY_REUSED');
  return priorOrder;
 }
 const instrumentForQuote=await db.instrument.findUnique({where:{id:input.instrumentId},select:{symbol:true,price:true}});
 if(!instrumentForQuote)throw new Error('INSTRUMENT_UNAVAILABLE');
 const quote=await resolveDemoExecutionQuote(instrumentForQuote.symbol,input.side,Number(instrumentForQuote.price),input.observedAt);
 assertDemoOrderQuoteMatchesInput(input,quote);
 const create=()=>db.$transaction(async tx=>{
   const activeUser=await tx.user.findUnique({where:{id:userId},select:{accountMode:true,status:true,role:true,accountRestricted:true}});
   if(!activeUser||activeUser.status!=='ACTIVE'||activeUser.role!=='USER'||activeUser.accountRestricted)throw new Error('ORDER_ACCOUNT_UNAVAILABLE');
   if(activeUser.accountMode!==accountMode)throw new Error('ACCOUNT_MODE_CHANGED');
   const prior=await tx.order.findUnique({where:{idempotencyKey},include:{executions:true,instrument:true}});
   if(prior){if(!matchesOrder(prior,userId,accountMode,input))throw new Error('IDEMPOTENCY_KEY_REUSED');return prior;}
   const inst=await tx.instrument.findUnique({where:{id:input.instrumentId}}); if(!inst||!inst.enabled)throw new Error('INSTRUMENT_UNAVAILABLE');
   await lockWalletCurrencies(tx,userId,accountMode,[inst.quoteAsset,inst.baseAsset]);
   assertOrderQuoteMatchesInput(input,quote);
   const market=quote.price; const marketDecimal=new Prisma.Decimal(market);
   const price=input.price===undefined?undefined:Number(input.price); const stop=input.stopPrice===undefined?undefined:Number(input.stopPrice);
   const quantity=new Prisma.Decimal(input.quantity);
   if(accountMode===AccountMode.DEMO&&input.side===OrderSide.BUY){
    const config=getDemoAiConfig();
    const existingPosition=await tx.position.findFirst({where:{userId,instrumentId:inst.id,accountMode,status:'OPEN',side:OrderSide.BUY},select:{quantity:true}});
    const currentExposure=(existingPosition?.quantity??new Prisma.Decimal(0)).mul(marketDecimal);
    const executionCostBps=config.slippageBps+config.spreadBps/2;
    const proposedExecutionPrice=marketDecimal.mul(new Prisma.Decimal(1).plus(new Prisma.Decimal(executionCostBps).div(10_000)));
    const proposedExposure=new Prisma.Decimal(input.quantity).mul(proposedExecutionPrice);
    if(currentExposure.plus(proposedExposure).gt(config.maxPositionUsd))throw new Error('DEMO_POSITION_LIMIT');
   }
   if(input.side===OrderSide.BUY){
    assertMinimumUsdNotional(quantity,marketDecimal);
   }else{
    const position=await tx.position.findFirst({where:{userId,instrumentId:inst.id,accountMode,status:'OPEN',side:OrderSide.BUY}});
    const reservations=await tx.order.aggregate({where:{userId,instrumentId:inst.id,accountMode,side:OrderSide.SELL,status:OrderStatus.OPEN},_sum:{quantity:true}});
    const owned=position?.quantity??new Prisma.Decimal(0);
    const reserved=reservations._sum.quantity??new Prisma.Decimal(0);
    assertSellableQuantity(owned,reserved,quantity);
    if(!owned.minus(reserved).eq(quantity))assertMinimumUsdNotional(quantity,marketDecimal);
   }
  const order=await tx.order.create({data:{userId,instrumentId:inst.id,accountMode,side:input.side,type:input.type,quantity:input.quantity,price,stopPrice:stop,idempotencyKey,status:OrderStatus.OPEN}});
  await tx.auditLog.create({data:{actorId:userId,action:`${accountMode}_SIMULATED_ORDER_SUBMITTED`,entity:'ORDER',entityId:order.id,metadata:{newState:OrderStatus.OPEN,accountMode,simulated:true,executionProvider:quote.source,marketQuotePrice:quote.price,marketQuoteTimestamp:quote.updatedAt,instrumentId:inst.id,side:input.side,type:input.type,quantity:order.quantity.toString(),expectedPrice:input.expectedPrice,observedAt:input.observedAt}}});
  await createNotification(tx,{userId,type:NotificationType.TRADE,title:`${accountMode} order submitted`,message:`Your ${input.side.toLowerCase()} ${input.type.toLowerCase()} order for ${inst.symbol} was submitted to the internal paper-trading engine.`,dedupeKey:`order:${order.id}:submitted`,relatedEntity:'ORDER',relatedId:order.id,actionUrl:'/trade'});
   if(!executable(input.type,input.side,market,price,stop))return order;
   return executeOrderTx(tx,order.id,quote);
 },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:5_000,timeout:15_000});
 try{return await create();}
 catch(error){
  if(error&&typeof error==='object'&&'code'in error&&['P2002','P2034'].includes(String(error.code))){
   const existing=await db.order.findUnique({where:{idempotencyKey},include:{executions:true,instrument:true}});
   if(existing&&matchesOrder(existing,userId,accountMode,input))return existing;
   if(existing)throw new Error('IDEMPOTENCY_KEY_REUSED');
  }
  throw error;
 }
}

export async function processOpenOrders(){
 const orders=await db.order.findMany({where:{status:{in:[OrderStatus.OPEN,OrderStatus.PARTIALLY_FILLED]},providerName:null,accountMode:AccountMode.DEMO},include:{instrument:true},take:500,orderBy:{createdAt:'asc'}});
 for(const o of orders){
   let quote:ValidatedExecutionQuote;
   try{quote=await resolveDemoExecutionQuote(o.instrument.symbol,o.side,Number(o.instrument.price))}catch{continue}
   const hit=executable(o.type,o.side,quote.price,o.price===null?undefined:Number(o.price),o.stopPrice===null?undefined:Number(o.stopPrice));
   if(!hit)continue;
  try{await db.$transaction(tx=>executeOrderTx(tx,o.id,quote),{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:5_000,timeout:15_000});}
  catch(e){if(e instanceof Error&&['INSUFFICIENT_SIMULATED_BALANCE','INSUFFICIENT_POSITION','ORDER_ACCOUNT_UNAVAILABLE','ORDER_NOT_OPEN','ORDER_FILLED'].includes(e.message))await db.$transaction(async tx=>{const rejected=await tx.order.updateMany({where:{id:o.id,status:{in:[OrderStatus.OPEN,OrderStatus.PARTIALLY_FILLED]}},data:{status:OrderStatus.REJECTED}});if(rejected.count){await tx.auditLog.create({data:{actorId:o.userId,action:`${o.accountMode}_SIMULATED_ORDER_REJECTED`,entity:'ORDER',entityId:o.id,metadata:{oldState:o.status,newState:OrderStatus.REJECTED,accountMode:o.accountMode,simulated:true,reason:e.message}}});await createNotification(tx,{userId:o.userId,type:NotificationType.TRADE,title:`${o.accountMode} order rejected`,message:`Your ${o.side.toLowerCase()} order for ${o.instrument.symbol} was rejected in the DEMO account.`,dedupeKey:`order:${o.id}:rejected`,relatedEntity:'ORDER',relatedId:o.id,actionUrl:'/trade'});}});}
 }
}
