param(
    [ValidatePattern('\A(?:[01][0-9]|2[0-3]):[0-5][0-9]\z')]
    [string]$DailyTime
)
$ErrorActionPreference = 'Stop'
$taskName = 'TechNewsAgent-Daily'
$taskPath = '\'
if ((Get-TimeZone).GetUtcOffset((Get-Date)) -ne [TimeSpan]::FromHours(8)) {
    throw 'The daily task requires Beijing time on this computer.'
}

function Read-DailyTime($task) {
    $triggers = @($task.Triggers)
    if ($task.State -eq 'Disabled' -or $triggers.Count -ne 1 -or
        $triggers[0].CimClass.CimClassName -ne 'MSFT_TaskDailyTrigger' -or
        $triggers[0].DaysInterval -ne 1 -or -not $triggers[0].Enabled) {
        throw 'Expected one enabled daily trigger.'
    }
    return ([datetimeoffset]$triggers[0].StartBoundary).ToLocalTime().ToString('HH:mm')
}

$task = Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath
$currentTime = Read-DailyTime $task
if ($DailyTime -and $DailyTime -cne $currentTime) {
    $first = (Get-Date).Date + [TimeSpan]::ParseExact($DailyTime, 'hh\:mm', [CultureInfo]::InvariantCulture)
    if ($first -le (Get-Date)) { $first = $first.AddDays(1) }
    $trigger = New-ScheduledTaskTrigger -Daily -At $first
    Set-ScheduledTask -TaskName $taskName -TaskPath $taskPath -Trigger $trigger | Out-Null
}

# Read back both the installed trigger and the scheduler's next occurrence.
$expected = if ($DailyTime) { $DailyTime } else { $currentTime }
for ($attempt = 0; $attempt -lt 4; $attempt++) {
    $actualTime = Read-DailyTime (Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath)
    $next = (Get-ScheduledTaskInfo -TaskName $taskName -TaskPath $taskPath).NextRunTime
    if ($actualTime -ceq $expected -and $next -gt (Get-Date) -and $next.ToString('HH:mm') -ceq $actualTime) {
        [ordered]@{time=$actualTime; nextRunTime=([datetimeoffset]$next).ToString('o')} | ConvertTo-Json -Compress
        exit 0
    }
    if ($attempt -lt 3) { Start-Sleep -Milliseconds 250 }
}
throw 'The scheduler has not confirmed the next occurrence.'
