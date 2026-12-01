param(
    [ValidatePattern('\A(?:[01][0-9]|2[0-3]):[0-5][0-9]\z')][string]$DailyTime,
    [ValidateSet('off','once','daily')][string]$Mode,
    [string]$OnceAt,
    [switch]$GetOccurrence,
    [switch]$StartDue
)
$ErrorActionPreference = 'Stop'
$taskName = 'TechNewsAgent-Daily'
$taskPath = '\'
if ((Get-TimeZone).GetUtcOffset((Get-Date)) -ne [TimeSpan]::FromHours(8)) {
    throw 'The daily task requires Beijing time on this computer.'
}

function Read-Plan($task) {
    $triggers = @($task.Triggers)
    if ($triggers.Count -ne 1 -or !$triggers[0].Enabled) { throw 'Expected one active trigger.' }
    $trigger = $triggers[0]
    $first = ([datetimeoffset]$trigger.StartBoundary).LocalDateTime
    $kind = $trigger.CimClass.CimClassName
    if ($kind -eq 'MSFT_TaskDailyTrigger' -and $trigger.DaysInterval -eq 1) { $kind = 'daily' }
    elseif ($kind -eq 'MSFT_TaskTimeTrigger') { $kind = 'once' }
    else { throw 'Unexpected trigger type.' }
    $enabled = [bool]$task.Settings.Enabled
    $mode = if ($enabled) { $kind } else { 'off' }
    $once = if ($mode -eq 'once') { ([datetimeoffset]$first).ToString('o') } else { $null }
    return [pscustomobject]@{mode=$mode; kind=$kind; time=$first.ToString('HH:mm'); enabled=$enabled; onceAt=$once; first=$first}
}

$task = Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath
$plan = Read-Plan $task
if ($StartDue) {
    # A registration or reconnect can happen after the intended instant.
    # Start the very same one-shot only, with the original occurrence identity.
    if (!$OnceAt -or $plan.mode -ne 'once' -or ([datetimeoffset]$OnceAt).LocalDateTime -ne $plan.first) {
        throw 'The pending one-shot no longer matches the Windows task.'
    }
    if ($plan.first -le (Get-Date) -and $task.State -ne 'Running') {
        Start-ScheduledTask -TaskName $taskName -TaskPath $taskPath
    }
}
if ($GetOccurrence) {
    $now = Get-Date
    $slot = $plan.first
    if ($plan.mode -eq 'daily') {
        $slot = $now.Date + $plan.first.TimeOfDay
        if ($slot -gt $now) { $slot = $slot.AddDays(-1) }
    }
    if ($plan.enabled -and $slot -ge $plan.first -and $slot -le $now) {
        [ordered]@{mode=$plan.mode; scheduledFor=$slot.ToString('yyyy-MM-ddTHH:mm'); onceAt=$plan.onceAt} | ConvertTo-Json -Compress
    }
    exit 0
}

if ($Mode) {
    if (!$DailyTime) { throw 'A schedule must include its Beijing clock time.' }
    if ($Mode -eq 'once') {
        if (!$OnceAt) { throw 'Expected one absolute instant.' }
        $first = ([datetimeoffset]::Parse($OnceAt)).LocalDateTime
        if ($first.ToString('HH:mm') -cne $DailyTime -or $first.Second -ne 0 -or $first.Millisecond -ne 0) {
            throw 'The one-shot and Beijing time differ.'
        }
    } else {
        $first = (Get-Date).Date + [TimeSpan]::ParseExact($DailyTime,'hh\:mm',[CultureInfo]::InvariantCulture)
        if ($first -le (Get-Date)) { $first=$first.AddDays(1) }
    }
    $kind = if ($Mode -eq 'once') {'once'} else {'daily'}
    $replace = $plan.kind -ne $kind -or $plan.time -cne $DailyTime -or
        ($Mode -ne 'off' -and !$plan.enabled) -or ($Mode -eq 'once' -and $plan.first -ne $first)
    if ($Mode -eq 'off' -and $plan.enabled) {
        Disable-ScheduledTask -TaskName $taskName -TaskPath $taskPath | Out-Null
    }
    $set = @{}
    if ($replace) {
        if ($kind -eq 'once') { $set.Trigger = New-ScheduledTaskTrigger -Once -At $first }
        else { $set.Trigger = New-ScheduledTaskTrigger -Daily -At $first }
    }
    if ($task.Settings.MultipleInstances -ne 'Parallel') {
        $settings = (Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath).Settings
        $settings.MultipleInstances = 0 # Parallel; each captured occurrence waits for the agent's process lock.
        $set.Settings = $settings
    }
    if ($set.Count) { Set-ScheduledTask -TaskName $taskName -TaskPath $taskPath @set | Out-Null }
    if ($Mode -ne 'off' -and !$plan.enabled) { Enable-ScheduledTask -TaskName $taskName -TaskPath $taskPath | Out-Null }
}

for ($attempt=0; $attempt -lt 5; $attempt++) {
    $actual = Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath
    $plan = Read-Plan $actual
    $next = $null
    $matches = !$Mode -or ($Mode -eq $plan.mode -and $DailyTime -ceq $plan.time -and
        ($Mode -ne 'once' -or $plan.first -eq $first))
    if ($matches -and $plan.enabled) {
        if ($plan.mode -eq 'daily' -or $plan.first -gt (Get-Date)) {
            $registered = (Get-ScheduledTaskInfo -TaskName $taskName -TaskPath $taskPath).NextRunTime
            $matches = $registered -gt (Get-Date) -and $registered.ToString('HH:mm') -ceq $plan.time -and
                ($plan.mode -ne 'once' -or $plan.first -eq $registered)
            if ($matches) { $next = ([datetimeoffset]$registered).ToString('o') }
        }
    }
    if ($matches) {
        [ordered]@{mode=$plan.mode; enabled=$plan.enabled; time=$plan.time; onceAt=$plan.onceAt;
                   nextRunTime=$next; running=($actual.State -eq 'Running')} | ConvertTo-Json -Compress
        exit 0
    }
    if ($attempt -lt 4) { Start-Sleep -Milliseconds 250 }
}
throw 'The scheduler has not confirmed the schedule.'
