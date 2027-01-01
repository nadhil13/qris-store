export const INVENTORY_SCRIPT = String.raw`
local RECLAIM_LIMIT = 128
local RECORD_LIMIT = 5000
local function fail(code, status) return {ok=false, code=code, status=status or 409} end
local function decode(raw)
  local ok, value = pcall(cjson.decode, raw)
  if not ok or type(value) ~= 'table' then error('Invalid stored JSON') end
  return value
end
local fields = {
  state={stock='map',holds='holds',orders='records'},
  record={order='order',quantities='map'},
  hold={quantities='map'},
  order={items='items',timeline='timeline'},
  response={order='order',orders='orderList',stock='snapshot',entries='responses'},
  snapshot={products='map'}
}
local elements = {responses='response',records='record',holds='hold',orderList='order'}
local arrays = {responses=true,items=true,timeline=true,orderList=true}
local function encode(value, context)
  if type(value) ~= 'table' then return cjson.encode(value) end
  local parts = {}
  if arrays[context] or (context==nil and #value>0) then
    for _, v in ipairs(value) do table.insert(parts, encode(v,elements[context])) end
    return '[' .. table.concat(parts, ',') .. ']'
  end
  for k,v in pairs(value) do
    local child=elements[context] or (fields[context] and fields[context][k])
    table.insert(parts,cjson.encode(tostring(k)) .. ':' .. encode(v,child))
  end
  return '{' .. table.concat(parts, ',') .. '}'
end
local function integer(n, max) return type(n)=='number' and n>=0 and n<=max and n==math.floor(n) end
local function run()
  local input=decode(ARGV[1])
  local time=redis.call('TIME')
  local now=tonumber(time[1])*1000+math.floor(tonumber(time[2])/1000)
  local settingsRaw=redis.call('GET',KEYS[2])
  local settings=settingsRaw and decode(settingsRaw) or {}
  local products=settings.products
  if products==nil or products==cjson.null then products=input.seedProducts end
  if type(products)~='table' or #products>2000 then return fail('CATALOG_UNAVAILABLE',503) end
  local catalog={}
  for _,p in ipairs(products) do
    if type(p)~='table' or type(p.id)~='string' or catalog[p.id] or type(p.name)~='string' or not integer(p.price,1000000000) then return fail('CATALOG_INVALID',503) end
    if p.stock~=nil and p.stock~=cjson.null and not integer(p.stock,1000000000) then return fail('CATALOG_INVALID',503) end
    if p.requiresShipping~=nil and p.requiresShipping~=cjson.null and type(p.requiresShipping)~='boolean' then return fail('CATALOG_INVALID',503) end
    if p.variants~=nil and type(p.variants)~='table' then return fail('CATALOG_INVALID',503) end
    local labels={}
    for _,v in ipairs(p.variants or {}) do
      if type(v)~='table' or type(v.label)~='string' or labels[v.label] or type(v.delta)~='number' or v.delta~=math.floor(v.delta) or math.abs(v.delta)>1000000000 or p.price+v.delta<0 then return fail('CATALOG_INVALID',503) end
      labels[v.label]=true
    end
    catalog[p.id]=p
  end
  local raw=redis.call('GET',KEYS[1])
  local state
  if raw then state=decode(raw) else
    state={version=1,revision=0,stock={},holds={},orders={},sequence=0}
    for id,p in pairs(catalog) do state.stock[id]=p.stock==nil and cjson.null or p.stock end
  end
  if state.version~=1 or not integer(state.revision,9007199254740000) or not integer(state.sequence,9007199254740000) or type(state.stock)~='table' or type(state.holds)~='table' or type(state.orders)~='table' then error('Invalid inventory state') end
  local initialRevision=state.revision
  local statuses={awaiting_payment=true,paid=true,processing=true,ready=true,completed=true,cancelled=true,expired=true}
  local hasEmptyArray=false
  local count=0
  for id,record in pairs(state.orders) do
    count=count+1
    if count>RECORD_LIMIT or type(record)~='table' or type(record.order)~='table' or type(record.order.items)~='table' or type(record.order.timeline)~='table' or type(record.order.payment)~='table' or type(record.quantities)~='table' or not integer(record.sequence,state.sequence) or type(record.capabilityHash)~='string' or type(record.fingerprint)~='string' then error('Invalid order state') end
    if #record.order.items==0 or #record.order.timeline==0 then hasEmptyArray=true end
    if not statuses[record.order.status] then error('Invalid order status') end
    for pid,qty in pairs(record.quantities) do if not integer(qty,99) or qty<1 or state.stock[pid]==nil then error('Invalid order quantities') end end
  end
  for id,stock in pairs(state.stock) do if stock~=cjson.null and not integer(stock,1000000000) then error('Invalid stock state') end end
  local expired={}
  for id,hold in pairs(state.holds) do
    if type(hold)~='table' or not integer(hold.expiresAt,9007199254740991) or type(hold.quantities)~='table' or not state.orders[id] or state.orders[id].order.status~='awaiting_payment' then error('Invalid hold state') end
    for pid,qty in pairs(hold.quantities) do if not integer(qty,99) or qty<1 or state.stock[pid]==nil then error('Invalid hold quantities') end end
    if hold.expiresAt<=now then table.insert(expired,id) end
  end
  table.sort(expired,function(a,b)
    if a==b then return false end
    if a==input.id then return true end
    if b==input.id then return false end
    return state.holds[a].expiresAt < state.holds[b].expiresAt
  end)
  local function release(quantities)
    for id,qty in pairs(quantities) do
      if state.stock[id]~=cjson.null then
        if state.stock[id]+qty>1000000000 then error('Stock overflow') end
        state.stock[id]=state.stock[id]+qty
      end
    end
  end
  local function transition(order,status,note)
    local entry=state.orders[order.id]
    if (status=='cancelled' or status=='expired') and entry.offerKeys then
      for _,key in ipairs(entry.offerKeys) do state.offerUses[key]=state.offerUses[key]-1 end
      entry.offerKeys=nil
    end
    state.orders[order.id].changedRevision=state.revision+1
    local updatedAt=math.max(now,(tonumber(order.updatedAt) or 0)+1)
    order.status=status; order.updatedAt=updatedAt
    table.insert(order.timeline,{status=status,at=updatedAt,by='server',note=note or ''})
  end
  for i=1,math.min(#expired,RECLAIM_LIMIT) do
    local id=expired[i]
    release(state.holds[id].quantities)
    state.holds[id]=nil
    transition(state.orders[id].order,'expired')
    state.revision=state.revision+1
  end
  local function snapshot() return {revision=state.revision,products=state.stock,serverTime=now} end
  local function success(order) return {ok=true,order=order,stock=snapshot()} end
  local function cancelledQr(order)
    return order.cancelledBy=='buyer' and order.payment.method=='qris' and now<order.expiresAt
  end
  local archive=KEYS[1]..':archive'
  local index=archive..':index'
  local refs=archive..':refs'
  local function execute()
    if input.action=='order_batch' then
      if #expired>RECLAIM_LIMIT then return fail('RECLAIM_REQUIRED',503) end
      local orders={}
      for i,query in ipairs(input.queries) do
        local r=state.orders[query.id]
        if not r then
          local saved=redis.call('HGET',archive,query.id)
          if saved then r=decode(saved) end
        end
        orders[i]=r and r.capabilityHash==query.capabilityHash and r.order or false
      end
      return {ok=true,orders=orders,stock=snapshot()}
    end
    if input.action=='history' then
      local records={}
      for _,r in pairs(state.orders) do table.insert(records,r) end
      table.sort(records,function(a,b) return a.sequence>b.sequence end)
      local orders={}
      local total=0
      local function include(o)
        if (input.status=='' or input.status==o.status) and o.createdAt>=input.start and o.createdAt<input.untilMs and string.find(string.lower(o.invoice),input.q,1,true) then
          total=total+1
          if total>input.offset and #orders<input.limit then table.insert(orders,o) end
        end
      end
      local archived=redis.call('ZCARD',index)
      if archived==0 then
        for _,r in ipairs(records) do include(r.order) end
      else
        local cursor=1
        for i=0,archived-1,256 do
          for _,key in ipairs(redis.call('ZREVRANGE',index,i,i+255)) do
            local meta=decode(key)
            while records[cursor] and records[cursor].sequence>meta.sequence do
              include(records[cursor].order)
              cursor=cursor+1
            end
            if not state.orders[meta.id] then include(meta) end
          end
        end
        for i=cursor,#records do include(records[i].order) end
        for i,o in ipairs(orders) do
          if not o.payment then orders[i]=decode(redis.call('HGET',archive,o.id)).order end
        end
      end
      return {ok=true,orders=orders,total=total,archived=archived,revision=state.revision}
    end
    if input.action=='stock' then return {ok=true,stock=snapshot(),reclaimPending=#expired>RECLAIM_LIMIT} end
    if input.action=='list' then
      local records={}
      if input.since and input.since<=state.revision then
        for _,record in pairs(state.orders) do
          if (record.changedRevision or 0)>input.since then table.insert(records,record) end
        end
        table.sort(records,function(a,b) return a.changedRevision<b.changedRevision end)
        local orders={}
        for i=1,math.min(#records,200) do table.insert(orders,records[i].order) end
        local nextRevision=#records>200 and records[200].changedRevision or state.revision
        return {ok=true,orders=orders,nextRevision=nextRevision,stock=snapshot(),reclaimPending=#expired>RECLAIM_LIMIT}
      end
      for _,record in pairs(state.orders) do table.insert(records,record) end
      table.sort(records,function(a,b) return a.sequence>b.sequence end)
      local orders={}
      for i=1,math.min(#records,200) do table.insert(orders,records[i].order) end
      return {ok=true,orders=orders,stock=snapshot(),reclaimPending=#expired>RECLAIM_LIMIT}
    end
    local record=state.orders[input.id]
    if not record and (input.action=='order' or input.action=='reserve') then
      local saved=redis.call('HGET',archive,input.id)
      if saved then record=decode(saved) end
    end
    if input.action=='order' then
      if not record or record.capabilityHash~=input.capabilityHash then return fail('ORDER_NOT_FOUND',404) end
      return success(record.order)
    end
    if input.action=='reserve' and record then
      if record.capabilityHash~=input.capabilityHash then return fail('IDEMPOTENCY_CONFLICT') end
      if record.fingerprint~=input.fingerprint then return fail('IDEMPOTENCY_CONFLICT') end
      return success(record.order)
    end
    if #expired>RECLAIM_LIMIT then return fail('RECLAIM_REQUIRED',503) end
    if input.action=='reserve' then
      local cash=input.paymentMethod=='cash'
      if count>=400 then
        local moved=0
        for id,entry in pairs(state.orders) do
          local o=entry.order
          if (o.status=='completed' or o.status=='expired' or o.status=='cancelled') and not state.holds[id]
              and (o.expiresAt or 0)<=now and (count>=4500 or (o.updatedAt or now)<now-2592000000) then
            local meta={id=id,invoice=o.invoice,createdAt=o.createdAt,status=o.status,sequence=entry.sequence}
            redis.call('HSET',archive,id,encode(entry,'record'))
            redis.call('ZADD',index,entry.sequence,cjson.encode(meta))
            if type(o.payment.reference)=='string' and o.payment.reference~='' then redis.call('HSET',refs,o.payment.reference,id) end
            state.orders[id]=nil
            count=count-1
            moved=moved+1
            if moved>=100 then break end
          end
        end
        if moved>0 then state.revision=state.revision+1 end
      end
      if count>=RECORD_LIMIT then return fail('ORDER_CAPACITY_REACHED',503) end
      if not cash and type(settings.store)=='table' and settings.store.isOpen==false then return fail('STORE_CLOSED') end
      local items,quantities={},{}
      local subtotal,itemCount,digitalOnly,allDigital=0,0,true,true
      local seen={}
      for _,line in ipairs(input.items) do
        local p=catalog[line.productId]
        if not p or p.isAvailable==false then return fail('PRODUCT_UNAVAILABLE') end
        if state.stock[p.id]==nil then return fail('STOCK_NOT_INITIALIZED') end
        local label=line.variant
        local delta=0
        if #(p.variants or {})>0 then
          if label=='' then label=p.variants[1].label end
          local found=false
          for _,v in ipairs(p.variants) do if v.label==label then delta=v.delta; found=true end end
          if not found then return fail('INVALID_VARIANT',400) end
        elseif label~='' then return fail('INVALID_VARIANT',400) end
        local key=p.id .. '::' .. label
        if seen[key] then return fail('DUPLICATE_LINE',400) end
        seen[key]=true
        local price=p.price+delta
        if not integer(price,1000000000) then return fail('CATALOG_INVALID',503) end
        quantities[p.id]=(quantities[p.id] or 0)+line.qty
        if quantities[p.id]>99 or (state.stock[p.id]~=cjson.null and quantities[p.id]>state.stock[p.id]) then return fail('OUT_OF_STOCK') end
        itemCount=itemCount+line.qty; subtotal=subtotal+price*line.qty
        local needsCourier=(p.requiresShipping==true) or ((p.requiresShipping==nil or p.requiresShipping==cjson.null) and p.category~='digital')
        if needsCourier then digitalOnly=false end
        if p.category~='digital' then allDigital=false end
        table.insert(items,{productId=p.id,name=p.name,image=p.image or '',variant=label,qty=line.qty,unitPrice=price,note=line.note})
      end
      local storeSettings=type(settings.store)=='table' and settings.store or {}
      local shippingEnabled=storeSettings.shippingEnabled~=false
      local pickupEnabled=storeSettings.pickupEnabled~=false
      local shipping
      if cash then
        shipping={id='pickup',name='Di kasir',price=0,eta='Langsung'}
      elseif digitalOnly then
        if allDigital then shipping={id='digital',name='Dikirim digital via WhatsApp',price=0,eta='Setelah pembayaran'}
        else shipping={id='no_courier',name='Tanpa kurir (diproses toko)',price=0,eta='Sesuai konfirmasi toko'} end
      elseif not shippingEnabled and not pickupEnabled then
        if input.shippingId=='no_courier' then
          shipping={id='no_courier',name='Tanpa kurir (diatur toko)',price=0,eta='Sesuai konfirmasi toko'}
        else return fail('INVALID_SHIPPING',400) end
      else
        for _,candidate in ipairs(input.commerce.shipping) do
          if candidate.id==input.shippingId then
            if (candidate.id=='pickup' and pickupEnabled) or (candidate.id~='pickup' and shippingEnabled) then
              shipping=candidate
            end
          end
        end
        if not shipping then return fail('INVALID_SHIPPING',400) end
        if shipping.id~='pickup' and shipping.id~='no_courier' and #input.customer.address==0 then return fail('ADDRESS_REQUIRED',400) end
      end
      local discount,sale,offerKeys=0,0,{}
      if not cash then
        local offersRaw=redis.call('GET',KEYS[1] .. ':offers')
        local offers=offersRaw and decode(offersRaw) or input.commerce
        if shipping.id=='instant' or shipping.id=='regular' then
          local address=' ' .. string.lower(string.gsub(input.customer.address,'[^a-zA-Z0-9]+',' ')) .. ' '
          local zone
          for _,z in ipairs(offers.zones or {}) do
            if (not zone or #z.area>#zone.area) and string.find(address,' ' .. string.lower(z.area) .. ' ',1,true) then zone=z end
          end
          if zone then shipping.price=zone[shipping.id]; shipping.eta=shipping.eta .. ' · ' .. zone.area end
        end
        local function eligible(item,key)
          if item.active==false or (item.startsAt and item.startsAt>now) or ((item.endsAt or 0)>0 and item.endsAt<=now) then return false end
          local used=state.offerUses and state.offerUses[key] or 0
          if (item.limit or 0)>0 and used>=item.limit then return false end
          table.insert(offerKeys,key)
          return true
        end
        local flash=offers.flash
        if type(flash)=='table' and eligible(flash,'f:' .. tostring(flash.startsAt)) then
          sale=math.floor(subtotal*flash.percent/100+0.5)
        end
        discount=sale
        if input.voucherCode~='' then
          local voucher
          for _,v in ipairs(offers.vouchers) do
            if v.code==input.voucherCode and eligible(v,'v:' .. v.code) then voucher=v; break end
          end
          if not voucher then return fail('INVALID_VOUCHER',400) end
          discount=sale+math.floor((subtotal-sale)*voucher.percent/100+0.5)
        end
      end
      local packaging=(not cash and not digitalOnly and shipping.id~='no_courier' and subtotal>0) and input.commerce.packagingFee or 0
      local shippingCost=subtotal>0 and shipping.price or 0
      local baseTotal=math.max(0,subtotal-discount+shippingCost+packaging)
      if (cash or input.expectedTotal~=nil) and input.expectedTotal~=baseTotal then return fail('PRICE_CHANGED') end
      local uniqueFlag=settings.uniqueCodeEnabled==true
      if type(settings.qris)=='table' and settings.qris.uniqueCodeEnabled~=nil then uniqueFlag=settings.qris.uniqueCodeEnabled==true end
      local uniqueCode=0
      if input.paymentMethod=='qris' and not input.gateway and uniqueFlag and baseTotal>0 then
        local usedTotals={}
        for id,entry in pairs(state.orders) do
          if ((entry.order.status=='awaiting_payment' and state.holds[id]) or cancelledQr(entry.order)) and entry.order.totals then
            usedTotals[entry.order.totals.total]=true
          end
        end
        local start=(state.sequence*137)%899
        for offset=0,898 do
          local candidate=101+((start+offset)%899)
          if not usedTotals[baseTotal+candidate] then uniqueCode=candidate; break end
        end
        if uniqueCode==0 then return fail('UNIQUE_CODE_EXHAUSTED') end
      end
      local totals={itemCount=itemCount,subtotal=subtotal,discount=discount,shippingCost=shippingCost,packaging=packaging,total=baseTotal+uniqueCode,digitalOnly=digitalOnly}
      if uniqueCode>0 then totals.uniqueCode=uniqueCode end
      if sale>0 then totals.flashDiscount=sale end
      local payload=''
      if type(settings.qris)=='table' then
        if type(settings.qris.payload)=='string' then payload=settings.qris.payload end
      elseif type(settings.payload)=='string' then
        payload=settings.payload
      end
      local order={id=input.id,invoice='AN' .. tostring(now) .. '-' .. tostring(state.sequence+1),createdAt=now,updatedAt=now,expiresAt=now+600000,status='awaiting_payment',items=items,totals=totals,voucherCode=input.voucherCode,customer=input.customer,shipping=shipping,payment={method=input.paymentMethod,payload=payload,paidAt=cjson.null,confirmedBy=cjson.null},timeline={{status='awaiting_payment',at=now,by='pelanggan'}}}
      for id,qty in pairs(quantities) do if state.stock[id]~=cjson.null then state.stock[id]=state.stock[id]-qty end end
      state.sequence=state.sequence+1
      state.orders[input.id]={order=order,capabilityHash=input.capabilityHash,fingerprint=input.fingerprint,sequence=state.sequence,quantities=quantities,changedRevision=state.revision+1}
      if cash then
        order.status='paid'
        order.payment={method='cash',paidAt=now,confirmedBy='kasir',payload=''}
        order.timeline={{status='paid',at=now,by='kasir'}}
      else
        state.holds[input.id]={expiresAt=order.expiresAt,quantities=quantities}
        if input.gateway then order.payment.gateway=input.gateway end
        if #offerKeys>0 then
          state.offerUses=state.offerUses or {}
          for _,key in ipairs(offerKeys) do state.offerUses[key]=(state.offerUses[key] or 0)+1 end
          state.orders[input.id].offerKeys=offerKeys
        end
      end
      state.revision=state.revision+1
      return success(order)
    end
    if input.action=='adjust' then
      if input.expectedRevision~=state.revision then return fail('REVISION_CONFLICT') end
      if not catalog[input.productId] then return fail('PRODUCT_NOT_FOUND',404) end
      local previous=state.stock[input.productId]
      local liability=0
      for _,entry in pairs(state.orders) do
        local status=entry.order.status
        if status~='completed' and status~='cancelled' and status~='expired' then
          local qty=entry.quantities[input.productId]
          if qty then
            if ((previous==cjson.null)~=(input.stock==cjson.null)) then return fail('ACTIVE_ORDER_MODE_CONFLICT') end
            liability=liability+qty
          end
        end
      end
      if input.stock~=cjson.null and input.stock+liability>1000000000 then return fail('STOCK_LIMIT_EXCEEDED',400) end
      state.stock[input.productId]=input.stock
      state.revision=state.revision+1
      return {ok=true,stock=snapshot()}
    end
    if input.action=='webhook_confirm' then
      local targetId,order
      local invoice=type(input.invoice)=='string' and input.invoice or ''
      local reqId=type(input.id)=='string' and input.id or ''
      local reqAmount=tonumber(input.amount or 0) or 0
      if reqAmount<=0 or reqAmount%1~=0 then return fail('INVALID_REQUEST',400) end
      local settled={paid=true,processing=true,ready=true,completed=true}
      local ref=type(input.reference)=='string' and input.reference or ''
      if ref~='' then
        local archivedId=redis.call('HGET',refs,ref)
        if archivedId then
          local o=decode(redis.call('HGET',archive,archivedId)).order
          if o.status=='completed' and o.payment.method=='qris' and o.totals.total==reqAmount and (invoice=='' or invoice==o.invoice) and (reqId=='' or reqId==o.id) then return success(o) end
          return fail('REFERENCE_CONFLICT')
        end
        for id,entry in pairs(state.orders) do
          local o=entry.order
          if o.payment and o.payment.reference==ref then
            if o.payment.method~='qris' or o.totals.total~=reqAmount or not settled[o.status]
              or (reqId~='' and reqId~=id) or (invoice~='' and invoice~=o.invoice) then return fail('REFERENCE_CONFLICT') end
            return success(o)
          end
        end
      end
      if reqId~='' then
        local rec=state.orders[reqId]
        if not rec then return fail('ORDER_NOT_FOUND',404) end
        targetId=reqId; order=rec.order
      elseif invoice~='' then
        for id,entry in pairs(state.orders) do
          if entry.order.invoice==invoice then targetId=id; order=entry.order; break end
        end
        if not order then return fail('ORDER_NOT_FOUND',404) end
      elseif reqAmount>0 then
        local matches={}
        local cancelledMatch=false
        for id,entry in pairs(state.orders) do
          local o=entry.order
          if cancelledQr(o) and o.totals.total==reqAmount then cancelledMatch=true end
          if o.payment and not o.payment.gateway and o.payment.method=='qris' and o.status=='awaiting_payment' and state.holds[id] and now<o.expiresAt and o.totals and o.totals.total==reqAmount then
            table.insert(matches,id)
          end
        end
        if #matches>1 or (#matches==1 and cancelledMatch) then return fail('AMBIGUOUS_AMOUNT') end
        if #matches==1 then
          targetId=matches[1]; order=state.orders[targetId].order
        else
          return fail('ORDER_NOT_FOUND',404)
        end
      else
        return fail('INVALID_REQUEST',400)
      end
      if not order.payment or order.payment.method~='qris' then return fail('PAYMENT_METHOD_MISMATCH') end
      if (order.payment.gateway=='midtrans')~=(input.confirmedBy=='midtrans') then return fail('PAYMENT_METHOD_MISMATCH') end
      if invoice~='' and order.invoice~=invoice then return fail('INVOICE_MISMATCH') end
      if not order.totals or order.totals.total~=reqAmount then return fail('AMOUNT_MISMATCH') end
      if settled[order.status] then
        if ref~='' and ref~=order.payment.reference then return fail('REFERENCE_CONFLICT') end
        return success(order)
      end
      if order.status~='awaiting_payment' or not state.holds[targetId] or now>=order.expiresAt then return fail('INVALID_TRANSITION') end
      if input.merchantAt and (input.merchantAt<order.createdAt-1000 or input.merchantAt>=order.expiresAt) then return fail('LATE_PAYMENT') end
      transition(order,'paid',type(input.note)=='string' and input.note or '')
      order.payment.paidAt=now
      order.payment.webhookAt=input.receivedAt
      order.payment.merchantAt=input.merchantAt
      order.payment.confirmedBy=(type(input.confirmedBy)=='string' and input.confirmedBy~='') and input.confirmedBy or 'gopay_merchant_webhook'
      if type(input.reference)=='string' and input.reference~='' then order.payment.reference=input.reference end
      state.holds[targetId]=nil
      state.revision=state.revision+1
      return success(order)
    end
    if not record then return fail('ORDER_NOT_FOUND',404) end
    local order=record.order
    if input.action=='confirm' then
      if order.payment.gateway then return fail('PAYMENT_METHOD_MISMATCH') end
      if order.status=='paid' then return success(order) end
      if order.status~='awaiting_payment' or not state.holds[input.id] or now>=order.expiresAt then return fail('INVALID_TRANSITION') end
      transition(order,'paid'); order.payment.paidAt=now; order.payment.confirmedBy='admin'; order.payment.reference=input.reference
      state.holds[input.id]=nil
    elseif input.action=='cancel' or input.action=='cancel_own' then
      if input.action=='cancel_own' then
        if record.capabilityHash~=input.capabilityHash then return fail('ORDER_NOT_FOUND',404) end
        if order.status=='cancelled' then return success(order) end
        if order.status~='awaiting_payment' or not state.holds[input.id] or now>=order.expiresAt then return fail('INVALID_TRANSITION') end
        order.cancelledBy='buyer'
        input.note='Dibatalkan oleh pembeli'
      end
      if order.status=='cancelled' then return success(order) end
      if state.holds[input.id] then release(record.quantities); state.holds[input.id]=nil
      elseif order.status~='expired' then release(record.quantities) end
      transition(order,'cancelled',input.note)
    elseif input.action=='advance' then
      local nextStatus={paid='processing',processing='ready',ready='completed'}
      local target=nextStatus[input.expectedStatus]
      if target and order.status==target then return success(order) end
      if order.status~=input.expectedStatus or not target then return fail('INVALID_TRANSITION') end
      transition(order,target)
    else return fail('INVALID_ACTION',400) end
    state.revision=state.revision+1
    return success(order)
  end
  local result
  if input.action=='webhook_batch' then
    if #expired>RECLAIM_LIMIT then return fail('RECLAIM_REQUIRED',503) end
    local batch=input
    local entries={}
    for i,query in ipairs(batch.queries) do
      if query.action~='webhook_confirm' then error('Invalid batch') end
      input=query
      entries[i]=execute()
    end
    input=batch
    result={ok=true,entries=entries}
  else
    result=execute()
  end
  local encodedResult=encode(result,'response')
  if not raw or state.revision~=initialRevision then
    -- Redis cjson encodes empty arrays as objects. Preserve the schema for legacy records.
    local encodedState=hasEmptyArray and encode(state,'state') or cjson.encode(state)
    local day=math.floor(now/86400000)
    local backup=KEYS[1]..':daily:'..day
    if state.sequence>0 and redis.call('EXISTS',backup)==0 then
      redis.call('HSET',backup,'inventory',encodedState,'settings',settingsRaw or '{}','offers',redis.call('GET',KEYS[1]..':offers') or '{}')
      redis.call('EXPIRE',backup,604800)
    end
    redis.call('SET',KEYS[1],encodedState)
    redis.pcall('PUBLISH','atelier.admin','changed')
    for _,entry in ipairs(result.entries or {result}) do
      if entry.order then redis.pcall('PUBLISH','atelier.order.'..entry.order.id,'changed') end
    end
  end
  return encodedResult
end
local ok,result=pcall(run)
if not ok then return cjson.encode(fail('INVENTORY_STATE_INVALID',503)) end
if type(result)=='table' then return encode(result,'response') end
return result
`;
